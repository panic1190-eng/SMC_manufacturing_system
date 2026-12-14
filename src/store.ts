import { useSyncExternalStore } from 'react'
import type {
  CloudFieldRecord,
  DB,
  FieldRecordType,
  MixFieldExec,
  MixOrder,
  ProductionRun,
  SheetLot,
} from './types'
import { seedDB } from './data/seed'

const KEY = 'smc-db-v1'

export interface MasterPayload {
  materials: DB['materials']
  products: DB['products']
  recipes: DB['recipes']
  machine: DB['machine']
  settingRuns: DB['settingRuns']
  mixOrders: DB['mixOrders']
  settings: Omit<DB['settings'], 'ocrApiKey'>
  audit: DB['audit']
}

export interface FieldSyncSpec {
  id: string
  recordType: FieldRecordType
  getPayload: (d: DB) => unknown
}

interface CloudBridge {
  onMasterChanged: (detail?: string) => void
  onFieldChanged: (id: string, recordType: FieldRecordType, payload: unknown, worker: string) => void
}

let cloudBridge: CloudBridge | null = null

export function registerCloudBridge(bridge: CloudBridge) {
  cloudBridge = bridge
}

function load(): DB {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      const s = seedDB()
      const pIds = new Set((parsed.products ?? []).map((x: { id: string }) => x.id))
      const rIds = new Set((parsed.recipes ?? []).map((x: { id: string }) => x.id))
      const moIds = new Set((parsed.mixOrders ?? []).map((x: { id: string }) => x.id))
      const lotIds = new Set((parsed.lots ?? []).map((x: { id: string }) => x.id))
      // 기존 로컬스토리지에 구버전 블레이드 두께(6mm)가 남아있으면 실제 설비 표준(2.5mm -> D/B 1.48~1.50mm)으로 자동 보정
      const migratedMachine =
        parsed.machine && parsed.machine.bladeMm === 6
          ? { ...parsed.machine, bladeMm: s.machine.bladeMm }
          : (parsed.machine ?? s.machine)
      const seedSrIds = new Set(s.settingRuns.map((x) => x.id))
      const seedRunIds = new Set(s.runs.map((x) => x.id))
      return {
        ...s,
        ...parsed,
        user: parsed.user || s.user,
        machine: migratedMachine,
        products: [...(parsed.products ?? []), ...s.products.filter((x) => !pIds.has(x.id))],
        recipes: [...s.recipes.filter((x) => !rIds.has(x.id)), ...(parsed.recipes ?? [])],
        settingRuns: [...s.settingRuns, ...(parsed.settingRuns ?? []).filter((x: { id: string }) => !seedSrIds.has(x.id))],
        mixOrders: [...s.mixOrders.filter((x) => !moIds.has(x.id)), ...(parsed.mixOrders ?? [])],
        runs: [...s.runs, ...(parsed.runs ?? []).filter((x: { id: string }) => !seedRunIds.has(x.id))],
        lots: [...s.lots.filter((x) => !lotIds.has(x.id)), ...(parsed.lots ?? [])],
        settings: { ...s.settings, ...(parsed.settings ?? {}) },
      }
    }
  } catch {
    /* 저장소를 못 쓰면 메모리로만 동작 */
  }
  return seedDB()
}

let db: DB = load()
const subs = new Set<() => void>()

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(db))
  } catch {
    /* ignore */
  }
}

function notify() {
  subs.forEach((f) => f())
}

export function getDB() {
  return db
}

/** 저장 + 감사 이력. audit가 있으면 변경 이력에 남긴다. */
export function update(fn: (d: DB) => DB, audit?: { action: string; detail: string }) {
  let next = fn(db)
  if (audit) {
    next = {
      ...next,
      audit: [
        { at: new Date().toISOString(), user: next.user || '(미입력)', ...audit },
        ...next.audit,
      ].slice(0, 1000),
    }
  }
  db = next
  persist()
  notify()
}

/** 관리자 마스터 데이터 수정 — 로컬 저장 + 온라인 클라우드 자동 게시 예약 */
export function updateMaster(fn: (d: DB) => DB, audit?: { action: string; detail: string }) {
  update(fn, audit)
  cloudBridge?.onMasterChanged(audit ? `${audit.action}: ${audit.detail}` : undefined)
}

/** 현장 작업자 실적 기록 — 로컬 저장 + 현장 실적 테이블(smc_field_records) 동기화 */
export function updateField(
  fn: (d: DB) => DB,
  fieldSync?: FieldSyncSpec,
  audit?: { action: string; detail: string },
) {
  update(fn, audit)
  if (fieldSync) {
    const payload = fieldSync.getPayload(db)
    if (payload !== undefined && payload !== null) {
      cloudBridge?.onFieldChanged(fieldSync.id, fieldSync.recordType, payload, db.user || '(작업자)')
    }
  }
}

export function extractMasterPayload(d: DB = db): MasterPayload {
  const { ocrApiKey: _omitKey, ...sharedSettings } = d.settings
  return {
    materials: d.materials,
    products: d.products,
    recipes: d.recipes,
    machine: d.machine,
    settingRuns: d.settingRuns,
    mixOrders: d.mixOrders,
    settings: sharedSettings,
    audit: d.audit.slice(0, 300),
  }
}

export function extractMixFieldExec(o: MixOrder): MixFieldExec {
  const lines: MixFieldExec['lines'] = {}
  for (const l of o.lines) {
    if (l.actualKg !== undefined || l.signedAt) {
      lines[l.materialId] = {
        actualKg: l.actualKg,
        signedBy: l.signedBy,
        signedAt: l.signedAt,
      }
    }
  }
  return {
    mixOrderId: o.id,
    lines,
    maxTempC: o.maxTempC,
    maxRpm: o.maxRpm,
    initViscPs: o.initViscPs,
    initViscTempC: o.initViscTempC,
    worker: o.worker,
    status: o.status,
    note: o.note,
    updatedAt: new Date().toISOString(),
  }
}

function mergeMixWithExec(order: MixOrder, exec?: MixFieldExec): MixOrder {
  if (!exec) return order
  return {
    ...order,
    lines: order.lines.map((l) => {
      const ex = exec.lines?.[l.materialId]
      if (!ex) return l
      return {
        ...l,
        actualKg: ex.actualKg ?? l.actualKg,
        signedBy: ex.signedBy ?? l.signedBy,
        signedAt: ex.signedAt ?? l.signedAt,
      }
    }),
    maxTempC: exec.maxTempC ?? order.maxTempC,
    maxRpm: exec.maxRpm ?? order.maxRpm,
    initViscPs: exec.initViscPs ?? order.initViscPs,
    initViscTempC: exec.initViscTempC ?? order.initViscTempC,
    worker: exec.worker || order.worker,
    status: exec.status ?? order.status,
    note: exec.note !== undefined && exec.note !== '' ? exec.note : order.note,
  }
}

/** 클라우드에서 내려받은 마스터 데이터 및 현장 실적을 로컬 DB에 병합 */
export function applyCloudSnapshot(
  master: Partial<MasterPayload> | null,
  fieldRecords: CloudFieldRecord[],
) {
  const s = seedDB()
  const cur = db

  const execByMixId = new Map<string, MixFieldExec>()
  const cloudRuns: ProductionRun[] = []
  const cloudLots: SheetLot[] = []

  for (const rec of fieldRecords) {
    if (!rec.payload || typeof rec.payload !== 'object') continue
    if (rec.record_type === 'mix_exec') {
      const ex = rec.payload as MixFieldExec
      if (ex.mixOrderId) execByMixId.set(ex.mixOrderId, ex)
    } else if (rec.record_type === 'prod_run') {
      const r = rec.payload as ProductionRun
      if (r.id) cloudRuns.push(r)
    } else if (rec.record_type === 'sheet_lot') {
      const l = rec.payload as SheetLot
      if (l.id) cloudLots.push(l)
    }
  }

  const baseMixOrders = Array.isArray(master?.mixOrders) ? master.mixOrders : cur.mixOrders
  const mergedMixOrders = baseMixOrders.map((o) => mergeMixWithExec(o, execByMixId.get(o.id)))

  // runs & lots: 클라우드 현장 실적 우선 + 로컬에만 있는 미동기화 항목 유지
  const cloudRunIds = new Set(cloudRuns.map((r) => r.id))
  const mergedRuns = [
    ...cloudRuns,
    ...cur.runs.filter((r) => !cloudRunIds.has(r.id)),
  ].sort((a, b) => b.date.localeCompare(a.date))

  const cloudLotIds = new Set(cloudLots.map((l) => l.id))
  const mergedLots = [
    ...cloudLots,
    ...cur.lots.filter((l) => !cloudLotIds.has(l.id)),
  ]

  const mergedAudit = Array.isArray(master?.audit)
    ? master.audit
    : cur.audit

  db = {
    ...s,
    ...cur,
    materials: Array.isArray(master?.materials) && master.materials.length > 0 ? master.materials : cur.materials,
    products: Array.isArray(master?.products) && master.products.length > 0 ? master.products : cur.products,
    recipes: Array.isArray(master?.recipes) && master.recipes.length > 0 ? master.recipes : cur.recipes,
    machine: master?.machine ? { ...s.machine, ...master.machine } : cur.machine,
    settingRuns: Array.isArray(master?.settingRuns) ? master.settingRuns : cur.settingRuns,
    mixOrders: mergedMixOrders,
    runs: mergedRuns,
    lots: mergedLots,
    settings: {
      ...s.settings,
      ...(master?.settings ?? cur.settings),
      // 로컬 장비 전용 OCR API Key는 클라우드 덮어쓰기에서 보호
      ocrApiKey: cur.settings.ocrApiKey,
      ocrProvider: cur.settings.ocrProvider || master?.settings?.ocrProvider || s.settings.ocrProvider,
    },
    audit: mergedAudit,
    user: cur.user,
  }
  persist()
  notify()
}

export function useDB(): DB {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => db,
  )
}

export function exportJSON(): string {
  return JSON.stringify(db, null, 2)
}

export function importJSON(text: string) {
  const d = JSON.parse(text)
  if (!d || !Array.isArray(d.materials) || !Array.isArray(d.recipes)) throw new Error('올바른 백업 파일이 아닙니다.')
  const s = seedDB()
  updateMaster(
    () => ({ ...s, ...d, settings: { ...s.settings, ...(d.settings ?? {}) } }),
    { action: '백업 복원', detail: '백업 파일에서 복원' },
  )
}

export function resetDB() {
  updateMaster(
    () => ({ ...seedDB(), user: db.user }),
    { action: '초기화', detail: '초기 데이터로 되돌림' },
  )
}

export function uid(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}
