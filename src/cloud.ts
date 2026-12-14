import { useSyncExternalStore } from 'react'
import {
  applyCloudSnapshot,
  extractMasterPayload,
  getDB,
  registerCloudBridge,
  update,
  type MasterPayload,
} from './store'
import {
  deleteLocalSheet,
  getLocalSheetUrl,
  listLocalSheets,
  saveLocalSheet,
  updateLocalSheet,
} from './localSheets'
import type { CloudFieldRecord, CloudMixSheet, FieldRecordType } from './types'

const CFG_KEY = 'smc-cloud-cfg-v1'
const SESSION_KEY = 'smc-cloud-session-v1'
const LOCAL_ADMIN_KEY = 'smc-local-admin-v1'
const ADMIN_EMAIL_DOMAIN = 'smc.local'

const DEFAULT_ADMIN_ID = (import.meta.env.VITE_ADMIN_ID ?? 'master').trim().toLowerCase()
const DEFAULT_ADMIN_PASS = (import.meta.env.VITE_ADMIN_PASS ?? '71024484a#').trim()

export interface AdminSession {
  accessToken: string
  refreshToken: string
  expiresAt: number // epoch ms
  userId: string
  email: string
  displayName: string
  role: string
  mode: 'cloud' | 'local'
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error'

export interface CloudState {
  url: string
  anonKey: string
  fromEnv: boolean
  configured: boolean
  session: AdminSession | null
  isAdmin: boolean
  adminMode: 'none' | 'local' | 'cloud'
  syncStatus: SyncStatus
  lastSyncedAt: string | null
  lastPublishedAt: string | null
  lastPublishedBy: string | null
  revision: number
  pendingPublish: boolean
  error: string | null
  notice: string | null
  mixSheets: CloudMixSheet[]
  loginModalOpen: boolean
  loginModalTab: 'login' | 'config'
}

const ENV_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const ENV_ANON = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()

function loadManualCfg(): { url: string; anonKey: string } {
  try {
    const raw = localStorage.getItem(CFG_KEY)
    if (raw) {
      const p = JSON.parse(raw) as { url?: string; anonKey?: string }
      return {
        url: (p.url ?? '').trim().replace(/\/+$/, ''),
        anonKey: (p.anonKey ?? '').trim(),
      }
    }
  } catch {
    /* ignore */
  }
  return { url: '', anonKey: '' }
}

function loadSavedSession(): AdminSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as AdminSession
    if (p && p.accessToken && p.refreshToken && p.userId) {
      return { ...p, mode: 'cloud' }
    }
  } catch {
    /* ignore */
  }
  return null
}

function saveSession(s: AdminSession | null) {
  try {
    if (s && s.mode === 'cloud') localStorage.setItem(SESSION_KEY, JSON.stringify(s))
    else localStorage.removeItem(SESSION_KEY)
  } catch {
    /* ignore */
  }
}

function loadLocalAdminSession(): AdminSession | null {
  try {
    const raw = localStorage.getItem(LOCAL_ADMIN_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as AdminSession
    if (p && p.mode === 'local' && p.expiresAt > Date.now()) return p
    localStorage.removeItem(LOCAL_ADMIN_KEY)
  } catch {
    /* ignore */
  }
  return null
}

function saveLocalAdminSession(s: AdminSession | null) {
  try {
    if (s && s.mode === 'local') localStorage.setItem(LOCAL_ADMIN_KEY, JSON.stringify(s))
    else localStorage.removeItem(LOCAL_ADMIN_KEY)
  } catch {
    /* ignore */
  }
}

function resolveCfg(): { url: string; anonKey: string; fromEnv: boolean } {
  if (ENV_URL && ENV_ANON) {
    return { url: ENV_URL, anonKey: ENV_ANON, fromEnv: true }
  }
  const m = loadManualCfg()
  return { url: m.url, anonKey: m.anonKey, fromEnv: false }
}

const initCfg = resolveCfg()
const initConfigured = Boolean(initCfg.url && initCfg.anonKey)
const initSession = initConfigured ? loadSavedSession() : loadLocalAdminSession()

let state: CloudState = {
  url: initCfg.url,
  anonKey: initCfg.anonKey,
  fromEnv: initCfg.fromEnv,
  configured: initConfigured,
  session: initSession,
  // 클라우드 모드에서는 서버(smc_admins) 검증 통과 시 true, 로컬 모드에서는 유효한 로컬 세션일 때 true
  isAdmin: !initConfigured && Boolean(initSession),
  adminMode: !initConfigured && initSession ? 'local' : 'none',
  syncStatus: 'idle',
  lastSyncedAt: null,
  lastPublishedAt: null,
  lastPublishedBy: null,
  revision: 0,
  pendingPublish: false,
  error: null,
  notice: null,
  mixSheets: [],
  loginModalOpen: false,
  loginModalTab: 'login',
}

const listeners = new Set<() => void>()

function setState(patch: Partial<CloudState>) {
  state = { ...state, ...patch }
  listeners.forEach((fn) => fn())
}

export function getCloud(): CloudState {
  return state
}

export function useCloud(): CloudState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state,
  )
}

export function useIsAdmin(): boolean {
  return useCloud().isAdmin
}

export function openLoginModal(tab: 'login' | 'config' = 'login') {
  setState({ loginModalOpen: true, loginModalTab: tab, error: null })
}

export function closeLoginModal() {
  setState({ loginModalOpen: false, error: null })
}

function headers(token?: string, extra?: Record<string, string>): Record<string, string> {
  return {
    apikey: state.anonKey,
    Authorization: `Bearer ${token || state.anonKey}`,
    ...extra,
  }
}

async function parseError(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as {
      error_description?: string
      msg?: string
      message?: string
      error?: string
      hint?: string
    }
    const raw = j.error_description || j.msg || j.message || j.error || ''
    if (raw.includes('Invalid login credentials')) return '관리자 ID 또는 비밀번호가 올바르지 않습니다.'
    if (raw.includes('Email not confirmed')) return '이메일 인증이 완료되지 않은 계정입니다. Supabase에서 Auto Confirm 해주세요.'
    if (raw.includes('row-level security')) return '관리자 권한이 없습니다. (Supabase RLS 차단됨)'
    if (raw) return j.hint ? `${raw} (${j.hint})` : raw
  } catch {
    /* ignore */
  }
  return `요청 실패 (HTTP ${res.status})`
}

/** 수동 클라우드(Supabase) 설정 저장 및 연결 테스트 */
export async function saveCloudConfig(rawUrl: string, rawAnonKey: string): Promise<void> {
  const url = rawUrl.trim().replace(/\/+$/, '')
  const anonKey = rawAnonKey.trim()
  if (!url || !anonKey) throw new Error('Supabase Project URL과 Anon Key를 모두 입력하세요.')
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && !/^https?:\/\//i.test(url)) {
    throw new Error('올바른 Supabase URL 형식이 아닙니다. (예: https://xxxx.supabase.co)')
  }

  const probe = await fetch(`${url}/rest/v1/smc_master_data?id=eq.main&select=id,revision`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
  })
  if (!probe.ok) {
    if (probe.status === 404 || probe.status === 400) {
      throw new Error('Supabase에 연결되었으나 smc_master_data 테이블이 없습니다. 먼저 supabase/schema.sql을 SQL Editor에서 실행하세요.')
    }
    throw new Error(`Supabase 연결 실패: ${await parseError(probe)}`)
  }

  try {
    localStorage.setItem(CFG_KEY, JSON.stringify({ url, anonKey }))
  } catch {
    /* ignore */
  }
  // 클라우드 전환 시 로컬 세션을 비우고 서버(Supabase Auth) 인증을 요구
  saveSession(null)
  saveLocalAdminSession(null)
  setState({
    url,
    anonKey,
    fromEnv: false,
    configured: true,
    session: null,
    isAdmin: false,
    adminMode: 'none',
    error: null,
    notice: 'Supabase 클라우드 연결이 확인되어 저장되었습니다. 관리자 ID(master)로 로그인하세요.',
  })
  await pullFromCloud()
}

export function clearCloudConfig() {
  try {
    localStorage.removeItem(CFG_KEY)
  } catch {
    /* ignore */
  }
  saveSession(null)
  saveLocalAdminSession(null)
  const resolved = resolveCfg()
  const configured = Boolean(resolved.url && resolved.anonKey)
  setState({
    url: resolved.url,
    anonKey: resolved.anonKey,
    fromEnv: resolved.fromEnv,
    configured,
    session: null,
    isAdmin: false,
    adminMode: 'none',
    syncStatus: 'idle',
    mixSheets: [],
    error: null,
    notice: '로컬 클라우드 연결 설정이 초기화되었습니다.',
  })
  if (!configured) {
    void listLocalSheets().then((sheets) => setState({ mixSheets: sheets }))
  }
}

async function verifyAdminRow(accessToken: string, userId: string): Promise<{ displayName: string; role: string } | null> {
  const res = await fetch(
    `${state.url}/rest/v1/smc_admins?user_id=eq.${encodeURIComponent(userId)}&select=user_id,email,display_name,role`,
    { headers: headers(accessToken) },
  )
  if (!res.ok) return null
  const rows = (await res.json()) as { user_id: string; email: string; display_name?: string; role?: string }[]
  if (!Array.isArray(rows) || rows.length === 0) return null
  return {
    displayName: rows[0].display_name || rows[0].email || '관리자',
    role: rows[0].role || 'admin',
  }
}

/** 토큰 만료 임박 시 자동 갱신 */
async function ensureFreshToken(): Promise<string> {
  const s = state.session
  if (!state.configured || !s || s.mode !== 'cloud') throw new Error('클라우드 관리자 로그인이 필요합니다.')

  if (Date.now() < s.expiresAt - 60_000) {
    return s.accessToken
  }

  const res = await fetch(`${state.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      apikey: state.anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ refresh_token: s.refreshToken }),
  })
  if (!res.ok) {
    saveSession(null)
    setState({ session: null, isAdmin: false, adminMode: 'none', error: '관리자 세션이 만료되었습니다. 다시 로그인하세요.' })
    throw new Error('관리자 세션이 만료되었습니다. 다시 로그인하세요.')
  }
  const data = (await res.json()) as {
    access_token: string
    refresh_token: string
    expires_in: number
  }
  const next: AdminSession = {
    ...s,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || s.refreshToken,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  }
  saveSession(next)
  setState({ session: next })
  return next.accessToken
}

/**
 * 관리자 ID/비밀번호 로그인
 * - Supabase 연결 시: ID에 '@'가 없으면 자동으로 '@smc.local'을 붙여 (예: master -> master@smc.local)
 *   Supabase Auth + smc_admins 서버 검증 수행 (클라이언트 우회 불가)
 * - Supabase 미연결(단독 실행/오프라인) 시: ID 'master' 계정으로 로컬 관리자 모드 활성화
 */
export async function signInAdmin(idOrEmail: string, password: string): Promise<AdminSession> {
  const rawId = idOrEmail.trim()
  if (!rawId || !password) {
    throw new Error('관리자 ID와 비밀번호를 모두 입력하세요.')
  }

  // 1) Supabase 미연결 상태: 로컬 관리자 모드 인증
  if (!state.configured) {
    const normalizedId = rawId.toLowerCase()
    const validId = normalizedId === DEFAULT_ADMIN_ID || normalizedId === `${DEFAULT_ADMIN_ID}@${ADMIN_EMAIL_DOMAIN}`
    if (!validId || password !== DEFAULT_ADMIN_PASS) {
      const msg = '관리자 ID 또는 비밀번호가 올바르지 않습니다.'
      setState({ error: msg })
      throw new Error(msg)
    }
    const localSession: AdminSession = {
      accessToken: '',
      refreshToken: '',
      expiresAt: Date.now() + 12 * 3600_000, // 12시간 유지
      userId: 'local-master',
      email: `${DEFAULT_ADMIN_ID}@${ADMIN_EMAIL_DOMAIN}`,
      displayName: `관리자 (${DEFAULT_ADMIN_ID})`,
      role: 'admin',
      mode: 'local',
    }
    saveLocalAdminSession(localSession)
    const localSheets = await listLocalSheets()
    setState({
      session: localSession,
      isAdmin: true,
      adminMode: 'local',
      mixSheets: localSheets,
      error: null,
      notice: `관리자(${DEFAULT_ADMIN_ID})로 로그인되었습니다. (로컬 모드 · 전사 온라인 동기화는 Supabase 연결 시 활성화)`,
    })
    if (!getDB().user.trim()) {
      update((d) => ({ ...d, user: localSession.displayName }))
    }
    return localSession
  }

  // 2) Supabase 연결 상태: 서버 Auth + smc_admins 화이트리스트 검증
  const email = rawId.includes('@') ? rawId : `${rawId.toLowerCase()}@${ADMIN_EMAIL_DOMAIN}`

  const res = await fetch(`${state.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: state.anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) {
    const msg = await parseError(res)
    setState({ error: msg })
    throw new Error(msg)
  }

  const data = (await res.json()) as {
    access_token: string
    refresh_token: string
    expires_in: number
    user: { id: string; email?: string }
  }

  const adminRow = await verifyAdminRow(data.access_token, data.user.id)
  if (!adminRow) {
    await fetch(`${state.url}/auth/v1/logout`, {
      method: 'POST',
      headers: headers(data.access_token),
    }).catch(() => {})
    const msg = '등록된 관리자 계정이 아닙니다. Supabase의 smc_admins 테이블에 등록된 계정만 로그인할 수 있습니다.'
    setState({ error: msg, session: null, isAdmin: false, adminMode: 'none' })
    throw new Error(msg)
  }

  const session: AdminSession = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    userId: data.user.id,
    email: data.user.email || email,
    displayName: adminRow.displayName,
    role: adminRow.role,
    mode: 'cloud',
  }
  saveSession(session)
  saveLocalAdminSession(null)
  setState({
    session,
    isAdmin: true,
    adminMode: 'cloud',
    error: null,
    notice: `관리자(${session.displayName})로 온라인 로그인되었습니다.`,
  })

  if (!getDB().user.trim()) {
    update((d) => ({ ...d, user: session.displayName }))
  }

  await pullFromCloud()
  return session
}

/** 관리자 로그아웃 */
export async function signOutAdmin(): Promise<void> {
  const token = state.session?.mode === 'cloud' ? state.session.accessToken : ''
  if (state.configured && token) {
    await fetch(`${state.url}/auth/v1/logout`, {
      method: 'POST',
      headers: headers(token),
    }).catch(() => {})
  }
  saveSession(null)
  saveLocalAdminSession(null)
  setState({
    session: null,
    isAdmin: false,
    adminMode: 'none',
    pendingPublish: false,
    error: null,
    notice: '관리자 로그아웃 되었습니다. (작업자 모드로 전환)',
  })
}

/** 클라우드에서 최신 마스터 데이터 · 배합지시서 파일함 · 현장 실적 불러오기 */
export async function pullFromCloud(): Promise<boolean> {
  if (!state.configured) {
    const localSheets = await listLocalSheets()
    setState({ mixSheets: localSheets })
    return false
  }
  if (state.pendingPublish) return false

  setState({ syncStatus: 'syncing', error: null })
  try {
    const token = state.session?.mode === 'cloud' ? await ensureFreshToken().catch(() => undefined) : undefined
    const h = headers(token)

    const [masterRes, sheetsRes, fieldRes] = await Promise.all([
      fetch(`${state.url}/rest/v1/smc_master_data?id=eq.main&select=id,payload,revision,updated_at,updated_by`, { headers: h }),
      fetch(`${state.url}/rest/v1/smc_mix_sheets?select=*&order=is_pinned.desc,uploaded_at.desc`, { headers: h }),
      fetch(`${state.url}/rest/v1/smc_field_records?select=id,record_type,payload,worker,updated_at&order=updated_at.desc`, { headers: h }),
    ])

    if (!masterRes.ok) throw new Error(await parseError(masterRes))

    const masterRows = (await masterRes.json()) as {
      id: string
      payload: Partial<MasterPayload>
      revision: number
      updated_at: string
      updated_by: string
    }[]
    const mixSheets = sheetsRes.ok ? ((await sheetsRes.json()) as CloudMixSheet[]) : state.mixSheets
    const fieldRecords = fieldRes.ok ? ((await fieldRes.json()) as CloudFieldRecord[]) : []

    const masterRow = masterRows[0] ?? null
    if (masterRow || fieldRecords.length > 0) {
      applyCloudSnapshot(masterRow?.payload ?? null, fieldRecords)
    }

    setState({
      syncStatus: 'synced',
      lastSyncedAt: new Date().toISOString(),
      lastPublishedAt: masterRow?.updated_at ?? state.lastPublishedAt,
      lastPublishedBy: masterRow?.updated_by ?? state.lastPublishedBy,
      revision: masterRow?.revision ?? state.revision,
      mixSheets: Array.isArray(mixSheets) ? mixSheets : [],
      error: null,
    })
    return true
  } catch (err) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    setState({
      syncStatus: offline ? 'offline' : 'error',
      error: offline ? '오프라인 상태입니다. 로컬 저장 데이터로 동작합니다.' : (err as Error).message,
    })
    return false
  }
}

/** 관리자 전용: 현재 마스터 데이터를 온라인 클라우드(smc_master_data)에 게시 */
export async function publishMasterToCloud(reason?: string): Promise<boolean> {
  if (!state.configured) {
    setState({ pendingPublish: false })
    return false
  }
  if (!state.isAdmin || !state.session || state.session.mode !== 'cloud') {
    setState({ pendingPublish: false, error: '온라인 관리자 로그인 상태에서만 클라우드 게시가 가능합니다.' })
    return false
  }

  setState({ syncStatus: 'syncing', error: null })
  try {
    const token = await ensureFreshToken()
    const payload = extractMasterPayload(getDB())
    const nextRev = (state.revision || 0) + 1
    const nowIso = new Date().toISOString()
    const publisher = state.session.displayName || state.session.email

    const res = await fetch(`${state.url}/rest/v1/smc_master_data`, {
      method: 'POST',
      headers: headers(token, {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation',
      }),
      body: JSON.stringify({
        id: 'main',
        payload,
        revision: nextRev,
        updated_at: nowIso,
        updated_by: publisher,
      }),
    })

    if (!res.ok) {
      throw new Error(await parseError(res))
    }

    setState({
      syncStatus: 'synced',
      pendingPublish: false,
      revision: nextRev,
      lastSyncedAt: nowIso,
      lastPublishedAt: nowIso,
      lastPublishedBy: publisher,
      error: null,
      notice: reason ? `온라인 게시 완료 (${reason})` : '마스터 데이터가 온라인에 게시되었습니다.',
    })
    return true
  } catch (err) {
    setState({
      syncStatus: 'error',
      pendingPublish: false,
      error: `온라인 게시 실패: ${(err as Error).message}`,
    })
    return false
  }
}

let publishTimer: ReturnType<typeof setTimeout> | null = null

export function scheduleMasterPublish(reason?: string) {
  if (!state.configured || !state.isAdmin || state.adminMode !== 'cloud') return
  setState({ pendingPublish: true })
  if (publishTimer) clearTimeout(publishTimer)
  publishTimer = setTimeout(() => {
    publishTimer = null
    void publishMasterToCloud(reason)
  }, 900)
}

/** 현장 작업자 실적 동기화 (디바운스 적용) */
const fieldTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function scheduleFieldSync(
  id: string,
  recordType: FieldRecordType,
  payload: unknown,
  worker: string,
) {
  if (!state.configured) return
  const prev = fieldTimers.get(id)
  if (prev) clearTimeout(prev)
  fieldTimers.set(
    id,
    setTimeout(async () => {
      fieldTimers.delete(id)
      try {
        const token = state.session?.mode === 'cloud' ? await ensureFreshToken().catch(() => undefined) : undefined
        const res = await fetch(`${state.url}/rest/v1/smc_field_records`, {
          method: 'POST',
          headers: headers(token, {
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates',
          }),
          body: JSON.stringify({
            id,
            record_type: recordType,
            payload,
            worker,
            updated_at: new Date().toISOString(),
          }),
        })
        if (res.ok) {
          setState({ lastSyncedAt: new Date().toISOString(), syncStatus: 'synced' })
        }
      } catch {
        /* 오프라인일 경우 로컬스토리지에 이미 저장됨 */
      }
    }, 650),
  )
}

/** 관리자 전용: 클라우드 현장 실적 레코드 삭제 */
export async function deleteFieldRecord(id: string): Promise<void> {
  if (!state.configured || !state.isAdmin || state.adminMode !== 'cloud') return
  try {
    const token = await ensureFreshToken()
    await fetch(`${state.url}/rest/v1/smc_field_records?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: headers(token),
    })
  } catch {
    /* ignore */
  }
}

const ALLOWED_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'xlsx', 'xls', 'csv'])
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB

function getFileExt(name: string): string {
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : ''
}

function guessMime(file: File, ext: string): string {
  if (file.type) return file.type
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (ext === 'xls') return 'application/vnd.ms-excel'
  if (ext === 'csv') return 'text/csv'
  return 'application/octet-stream'
}

export function getMixSheetUrl(storagePath: string): string {
  if (storagePath.startsWith('local://')) {
    return getLocalSheetUrl(storagePath)
  }
  if (!state.url) return ''
  const encoded = storagePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return `${state.url}/storage/v1/object/public/mix-sheets/${encoded}`
}

function sortMixSheets(list: CloudMixSheet[]): CloudMixSheet[] {
  return [...list].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    return b.uploaded_at.localeCompare(a.uploaded_at)
  })
}

/** 관리자 전용: 배합지시서 외부 파일(PDF·이미지·엑셀) 업로드 (클라우드 또는 로컬 IndexedDB) */
export async function uploadMixSheetFile(
  file: File,
  meta: {
    title: string
    mix_no: string
    recipe_name: string
    work_date: string
    batches: number
    note: string
    is_pinned: boolean
  },
): Promise<CloudMixSheet> {
  if (!state.isAdmin || !state.session) throw new Error('관리자 로그인 후 업로드할 수 있습니다.')

  const ext = getFileExt(file.name)
  if (!ALLOWED_EXTS.has(ext)) {
    throw new Error('지원하지 않는 파일 형식입니다. (PDF, PNG, JPG, WEBP, XLSX, XLS, CSV만 가능)')
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('파일 크기는 최대 20MB까지 업로드할 수 있습니다.')
  }

  const mime = guessMime(file, ext)
  const uploader = state.session.displayName || state.session.email

  // 로컬 모드 (Supabase 미연결 시 브라우저 IndexedDB 저장)
  if (!state.configured) {
    const row = await saveLocalSheet(file, {
      title: meta.title.trim() || file.name,
      mix_no: meta.mix_no.trim(),
      recipe_name: meta.recipe_name.trim(),
      work_date: meta.work_date,
      batches: meta.batches || 1,
      note: meta.note.trim(),
      is_pinned: meta.is_pinned,
      uploaded_by: uploader,
      mime,
    })
    update((d) => d, { action: '배합지시서 파일 등록(로컬)', detail: `${row.title} (${file.name})` })
    setState({
      mixSheets: sortMixSheets([row, ...state.mixSheets]),
      notice: `배합지시서 「${row.title}」이(가) 등록되었습니다. (로컬 저장 · 전사 공유는 Supabase 연결 시 자동 적용)`,
    })
    return row
  }

  // 클라우드 모드 (Supabase Storage + smc_mix_sheets DB)
  const token = await ensureFreshToken()
  const rand = Math.random().toString(36).slice(2, 8)
  const storagePath = `sheets/${Date.now()}-${rand}.${ext}`

  const upRes = await fetch(`${state.url}/storage/v1/object/mix-sheets/${storagePath}`, {
    method: 'POST',
    headers: headers(token, {
      'Content-Type': mime,
      'x-upsert': 'false',
    }),
    body: file,
  })
  if (!upRes.ok) {
    throw new Error(`파일 업로드 실패: ${await parseError(upRes)}`)
  }

  const dbRes = await fetch(`${state.url}/rest/v1/smc_mix_sheets`, {
    method: 'POST',
    headers: headers(token, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    }),
    body: JSON.stringify({
      title: meta.title.trim() || file.name,
      mix_no: meta.mix_no.trim(),
      recipe_name: meta.recipe_name.trim(),
      work_date: meta.work_date,
      batches: meta.batches || 1,
      note: meta.note.trim(),
      file_name: file.name,
      file_type: mime,
      file_size: file.size,
      storage_path: storagePath,
      is_pinned: meta.is_pinned,
      uploaded_by: uploader,
    }),
  })

  if (!dbRes.ok) {
    await fetch(`${state.url}/storage/v1/object/mix-sheets/${storagePath}`, {
      method: 'DELETE',
      headers: headers(token),
    }).catch(() => {})
    throw new Error(`문서 정보 저장 실패: ${await parseError(dbRes)}`)
  }

  const inserted = (await dbRes.json()) as CloudMixSheet[]
  const row = inserted[0]
  if (!row) throw new Error('문서 등록 응답을 확인할 수 없습니다.')

  update((d) => d, { action: '배합지시서 파일 업로드', detail: `${row.title} (${file.name})` })
  setState({
    mixSheets: sortMixSheets([row, ...state.mixSheets]),
    notice: `배합지시서 파일 「${row.title}」이(가) 온라인에 업로드되었습니다.`,
  })
  return row
}

/** 관리자 전용: 배합지시서 파일 메타데이터(제목·고정·메모 등) 수정 */
export async function updateMixSheetMeta(
  id: string,
  patch: Partial<Pick<CloudMixSheet, 'title' | 'mix_no' | 'recipe_name' | 'work_date' | 'batches' | 'note' | 'is_pinned'>>,
): Promise<void> {
  if (!state.isAdmin) throw new Error('관리자 권한이 필요합니다.')

  if (!state.configured) {
    const updated = await updateLocalSheet(id, patch)
    if (updated) {
      setState({
        mixSheets: sortMixSheets(state.mixSheets.map((s) => (s.id === id ? updated : s))),
        notice: `배합지시서 「${updated.title}」 정보가 수정되었습니다.`,
      })
    }
    return
  }

  const token = await ensureFreshToken()
  const res = await fetch(`${state.url}/rest/v1/smc_mix_sheets?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: headers(token, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    }),
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(await parseError(res))
  const rows = (await res.json()) as CloudMixSheet[]
  const updated = rows[0]
  if (updated) {
    setState({
      mixSheets: sortMixSheets(state.mixSheets.map((s) => (s.id === id ? updated : s))),
      notice: `배합지시서 「${updated.title}」 정보가 수정되었습니다.`,
    })
  }
}

/** 관리자 전용: 배합지시서 파일 삭제 */
export async function deleteMixSheetFile(sheet: CloudMixSheet): Promise<void> {
  if (!state.isAdmin) throw new Error('관리자 권한이 필요합니다.')

  if (!state.configured || sheet.storage_path.startsWith('local://')) {
    await deleteLocalSheet(sheet.id)
    update((d) => d, { action: '배합지시서 파일 삭제(로컬)', detail: `${sheet.title} (${sheet.file_name})` })
    setState({
      mixSheets: state.mixSheets.filter((s) => s.id !== sheet.id),
      notice: `배합지시서 「${sheet.title}」이(가) 삭제되었습니다.`,
    })
    return
  }

  const token = await ensureFreshToken()

  const dbRes = await fetch(`${state.url}/rest/v1/smc_mix_sheets?id=eq.${encodeURIComponent(sheet.id)}`, {
    method: 'DELETE',
    headers: headers(token),
  })
  if (!dbRes.ok) throw new Error(await parseError(dbRes))

  await fetch(`${state.url}/storage/v1/object/mix-sheets/${sheet.storage_path}`, {
    method: 'DELETE',
    headers: headers(token),
  }).catch(() => {})

  update((d) => d, { action: '배합지시서 파일 삭제', detail: `${sheet.title} (${sheet.file_name})` })
  setState({
    mixSheets: state.mixSheets.filter((s) => s.id !== sheet.id),
    notice: `배합지시서 「${sheet.title}」이(가) 삭제되었습니다.`,
  })
}

let bootDone = false
let pollHandle: ReturnType<typeof setInterval> | null = null

/** 앱 시작 시 세션 복구 + 초기 동기화 + 45초 주기 자동 새로고침 */
export function initCloudSync() {
  if (bootDone) return
  bootDone = true

  registerCloudBridge({
    onMasterChanged: (detail) => scheduleMasterPublish(detail),
    onFieldChanged: (id, recordType, payload, worker) => scheduleFieldSync(id, recordType, payload, worker),
  })

  if (!state.configured) {
    void listLocalSheets().then((sheets) => setState({ mixSheets: sheets }))
    return
  }

  void (async () => {
    if (state.session && state.session.mode === 'cloud') {
      try {
        const token = await ensureFreshToken()
        const adminRow = await verifyAdminRow(token, state.session.userId)
        if (adminRow) {
          const updated: AdminSession = {
            ...state.session,
            displayName: adminRow.displayName,
            role: adminRow.role,
            mode: 'cloud',
          }
          saveSession(updated)
          setState({ session: updated, isAdmin: true, adminMode: 'cloud' })
        } else {
          saveSession(null)
          setState({ session: null, isAdmin: false, adminMode: 'none' })
        }
      } catch {
        saveSession(null)
        setState({ session: null, isAdmin: false, adminMode: 'none' })
      }
    }
    await pullFromCloud()
  })()

  if (!pollHandle && typeof window !== 'undefined') {
    pollHandle = setInterval(() => {
      if (document.visibilityState === 'visible' && state.configured && !state.pendingPublish) {
        void pullFromCloud()
      }
    }, 45_000)
  }
}
