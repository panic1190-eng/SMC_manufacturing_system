import { useRef, useState, type FormEvent } from 'react'
import { Badge, Card, Field, Notice, Num } from '../ui'
import { extractMixFieldExec, updateField, updateMaster, uid, useDB } from '../store'
import { fmt, matLabel, matOf, nextMixNo, recipeName, today } from '../util'
import { scaleRecipe } from '../engine/calc'
import type { CloudMixSheet, MatCat, MixLine, MixOrder } from '../types'
import {
  deleteMixSheetFile,
  getMixSheetUrl,
  openLoginModal,
  publishMasterToCloud,
  pullFromCloud,
  updateMixSheetMeta,
  uploadMixSheetFile,
  useCloud,
} from '../cloud'
import { AdminGuardBanner } from '../components/AdminModal'

export const MIX_STEPS: { n: number; name: string; cats: MatCat[]; rpm: string }[] = [
  { n: 1, name: 'STEP 1 메인 액상·저수축제 혼합', cats: ['resin', 'lpa', 'sm'], rpm: '400 RPM' },
  { n: 2, name: 'STEP 2 첨가제·중합금지제', cats: ['additive', 'inhibitor'], rpm: '400 RPM' },
  { n: 3, name: 'STEP 3 경화제 (투입 후 파우더 전 고속 교반)', cats: ['initiator'], rpm: '600 RPM' },
  { n: 4, name: 'STEP 4 내부이형제·PE 파우더', cats: ['release', 'pe'], rpm: '600 RPM' },
  { n: 5, name: 'STEP 5 충진제 (2~3회 분할 투입)', cats: ['filler'], rpm: '750~950 RPM · 45℃ 이상 금지' },
  { n: 6, name: 'STEP 6 증점제·조색제 (별도 계량)', cats: ['thickener', 'color'], rpm: '배합지시서 기준' },
]

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function sheetKind(sheet: CloudMixSheet): 'pdf' | 'image' | 'excel' {
  const lower = sheet.file_name.toLowerCase()
  if (sheet.file_type.includes('pdf') || lower.endsWith('.pdf')) return 'pdf'
  if (sheet.file_type.startsWith('image/') || /\.(png|jpe?g|webp)$/.test(lower)) return 'image'
  return 'excel'
}

export default function Mixing() {
  const db = useDB()
  const cloud = useCloud()
  const isAdmin = cloud.isAdmin

  const [subTab, setSubTab] = useState<'orders' | 'files'>('orders')
  const [openId, setOpenId] = useState<string>(() => db.mixOrders[0]?.id ?? '')
  const usable = db.recipes.filter((r) => r.status !== 'retired')
  const [recipeId, setRecipeId] = useState(usable[0]?.id ?? '')
  const [resinKg, setResinKg] = useState(350)
  const [batches, setBatches] = useState(1)
  const [date, setDate] = useState(today())
  const [orderTitle, setOrderTitle] = useState('')
  const [orderNote, setOrderNote] = useState('')

  // 관리자 전용: 기존 배합지시서 인라인 편집 상태
  const [editId, setEditId] = useState<string>('')
  const [editDraft, setEditDraft] = useState<{
    title: string
    date: string
    resinKg: number
    batches: number
    note: string
    lines: MixLine[]
  } | null>(null)

  // 관리자 전용: 외부 배합지시서 파일 업로드 상태
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [selFile, setSelFile] = useState<File | null>(null)
  const [fTitle, setFTitle] = useState('')
  const [fMixNo, setFMixNo] = useState('')
  const [fRecipe, setFRecipe] = useState(usable[0] ? recipeName(usable[0]) : '')
  const [fDate, setFDate] = useState(today())
  const [fBatches, setFBatches] = useState(1)
  const [fNote, setFNote] = useState('')
  const [fPinned, setFPinned] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadMsg, setUploadMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)
  const [dragOver, setDragOver] = useState(false)

  // 파일함 검색·필터·미리보기·메타 편집
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | 'pdf' | 'image' | 'excel'>('all')
  const [previewSheet, setPreviewSheet] = useState<CloudMixSheet | null>(null)
  const [editingSheet, setEditingSheet] = useState<CloudMixSheet | null>(null)

  const order = db.mixOrders.find((o) => o.id === openId)
  const noUser = !db.user.trim()

  const create = () => {
    if (!isAdmin) {
      openLoginModal('login')
      return
    }
    const r = db.recipes.find((x) => x.id === recipeId)
    if (!r) return
    const scaled = scaleRecipe(r.lines, db.materials, resinKg).filter((l) => matOf(db, l.materialId)?.cat !== 'glass')
    if (scaled.length === 0) return
    const nowIso = new Date().toISOString()
    const publisher = cloud.session?.displayName || db.user || '관리자'
    const o: MixOrder = {
      id: uid('x'),
      no: nextMixNo(db, date),
      date,
      recipeId,
      resinKg,
      batches,
      lines: scaled.map((l) => ({ materialId: l.materialId, planKg: Number((l.kg * batches).toFixed(2)) })),
      tempC: [],
      worker: db.user,
      status: 'issued',
      note: orderNote.trim(),
      title: orderTitle.trim() || undefined,
      publishedAt: nowIso,
      publishedBy: publisher,
      updatedAt: nowIso,
    }
    updateMaster(
      (d) => ({ ...d, mixOrders: [o, ...d.mixOrders] }),
      { action: '배합지시서 온라인 발행', detail: `${o.no} ${recipeName(r)} ×${batches}` },
    )
    setOpenId(o.id)
    setOrderTitle('')
    setOrderNote('')
  }

  /** 현장 작업자/관리자 계량·서명 기록 -> smc_field_records 동기화 */
  const patchExec = (id: string, fn: (o: MixOrder) => MixOrder, audit?: { action: string; detail: string }) =>
    updateField(
      (d) => ({ ...d, mixOrders: d.mixOrders.map((o) => (o.id === id ? fn(o) : o)) }),
      {
        id: `mix-exec:${id}`,
        recordType: 'mix_exec',
        getPayload: (d) => {
          const found = d.mixOrders.find((x) => x.id === id)
          return found ? extractMixFieldExec(found) : null
        },
      },
      audit,
    )

  /** 관리자 전용: 기존 배합지시서 편집 시작 */
  const startEditOrder = (o: MixOrder) => {
    if (!isAdmin) return
    setEditId(o.id)
    setEditDraft({
      title: o.title ?? '',
      date: o.date,
      resinKg: o.resinKg,
      batches: o.batches,
      note: o.note,
      lines: o.lines.map((l) => ({ ...l })),
    })
  }

  const recalcEditLines = (o: MixOrder) => {
    if (!editDraft) return
    const r = db.recipes.find((x) => x.id === o.recipeId)
    if (!r) return
    const scaled = scaleRecipe(r.lines, db.materials, editDraft.resinKg).filter((l) => matOf(db, l.materialId)?.cat !== 'glass')
    const prevByMat = new Map(editDraft.lines.map((l) => [l.materialId, l]))
    setEditDraft({
      ...editDraft,
      lines: scaled.map((l) => {
        const old = prevByMat.get(l.materialId)
        return {
          materialId: l.materialId,
          planKg: Number((l.kg * editDraft.batches).toFixed(2)),
          actualKg: old?.actualKg,
          signedBy: old?.signedBy,
          signedAt: old?.signedAt,
        }
      }),
    })
  }

  const saveEditOrder = async (o: MixOrder) => {
    if (!isAdmin || !editDraft) return
    const nowIso = new Date().toISOString()
    const publisher = cloud.session?.displayName || db.user || '관리자'
    updateMaster(
      (d) => ({
        ...d,
        mixOrders: d.mixOrders.map((x) =>
          x.id === o.id
            ? {
                ...x,
                title: editDraft.title.trim() || undefined,
                date: editDraft.date,
                resinKg: editDraft.resinKg,
                batches: Math.max(1, Math.round(editDraft.batches)),
                note: editDraft.note,
                lines: editDraft.lines,
                publishedBy: publisher,
                updatedAt: nowIso,
              }
            : x,
        ),
      }),
      { action: '배합지시서 수정·게시', detail: `${o.no} (${publisher})` },
    )
    setEditId('')
    setEditDraft(null)
    if (cloud.configured) {
      await publishMasterToCloud(`배합지시서 ${o.no} 수정`)
    }
  }

  const deleteOrder = (o: MixOrder) => {
    if (!isAdmin) return
    if (!confirm(`배합지시서 ${o.no}을(를) 온라인 목록에서 삭제할까요?`)) return
    updateMaster(
      (d) => ({ ...d, mixOrders: d.mixOrders.filter((x) => x.id !== o.id) }),
      { action: '배합지시서 삭제', detail: o.no },
    )
    if (openId === o.id) setOpenId('')
    if (editId === o.id) {
      setEditId('')
      setEditDraft(null)
    }
  }

  const unlockOrder = (o: MixOrder) => {
    if (!isAdmin) return
    if (!confirm(`완료된 지시서 ${o.no}의 잠금을 해제하고 배합 중 상태로 되돌릴까요?`)) return
    patchExec(o.id, (x) => ({ ...x, status: 'mixing' }), { action: '배합 완료 잠금 해제', detail: o.no })
  }

  const pickFile = (file: File | null) => {
    setSelFile(file)
    setUploadMsg(null)
    if (file && !fTitle.trim()) {
      setFTitle(file.name.replace(/\.[^.]+$/, ''))
    }
  }

  const handleUploadSheet = async (e: FormEvent) => {
    e.preventDefault()
    if (!isAdmin) {
      openLoginModal('login')
      return
    }
    if (!selFile) {
      setUploadMsg({ kind: 'bad', text: '업로드할 배합지시서 파일(PDF·이미지·엑셀)을 선택하세요.' })
      return
    }
    setUploading(true)
    setUploadMsg(null)
    try {
      const row = await uploadMixSheetFile(selFile, {
        title: fTitle.trim() || selFile.name.replace(/\.[^.]+$/, ''),
        mix_no: fMixNo,
        recipe_name: fRecipe,
        work_date: fDate,
        batches: fBatches,
        note: fNote,
        is_pinned: fPinned,
      })
      setSelFile(null)
      setFTitle('')
      setFMixNo('')
      setFNote('')
      setFPinned(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setUploadMsg({ kind: 'ok', text: `「${row.title}」 파일이 온라인에 게시되었습니다. 모든 작업자 화면에서 바로 열람·인쇄할 수 있습니다.` })
    } catch (err) {
      setUploadMsg({ kind: 'bad', text: (err as Error).message })
    } finally {
      setUploading(false)
    }
  }

  const glassKg = (o: MixOrder) => {
    const r = db.recipes.find((x) => x.id === o.recipeId)
    if (!r) return 0
    return scaleRecipe(r.lines, db.materials, o.resinKg).filter((l) => matOf(db, l.materialId)?.cat === 'glass').reduce((s, l) => s + l.kg, 0) * o.batches
  }

  const filteredSheets = cloud.mixSheets.filter((s) => {
    if (typeFilter !== 'all' && sheetKind(s) !== typeFilter) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return [s.title, s.mix_no, s.recipe_name, s.file_name, s.note, s.uploaded_by, s.work_date]
      .join(' ')
      .toLowerCase()
      .includes(q)
  })

  return (
    <>
      <AdminGuardBanner message="일반 작업자는 게시된 배합지시서 열람·인쇄와 현장 투입량 계량·서명만 할 수 있습니다. 새 지시서 발행·수정 및 파일 업로드는 관리자 로그인 후 가능합니다." />

      <div className="row noprint" style={{ justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap' }}>
        <div className="seg-tabs">
          <button className={subTab === 'orders' ? 'on' : ''} onClick={() => setSubTab('orders')}>
            📋 온라인 배합지시서 ({db.mixOrders.length})
          </button>
          <button className={subTab === 'files' ? 'on' : ''} onClick={() => setSubTab('files')}>
            📎 배합지시서 파일함 · PDF/엑셀/이미지 ({cloud.mixSheets.length})
          </button>
        </div>
        <div className="row">
          {cloud.configured && (
            <button
              className="btn"
              disabled={cloud.syncStatus === 'syncing'}
              onClick={() => void pullFromCloud()}
            >
              {cloud.syncStatus === 'syncing' ? '⏳ 동기화 중...' : '🔄 최신 지시서 불러오기'}
            </button>
          )}
          {isAdmin && cloud.configured && (
            <button
              className="btn pri"
              disabled={cloud.syncStatus === 'syncing'}
              onClick={() => void publishMasterToCloud('배합지시서 수동 게시')}
            >
              ☁️ 지금 온라인 게시
            </button>
          )}
        </div>
      </div>

      {/* ==================================================================== */}
      {/* TAB 1: 시스템 배합지시서 (관리자 발행·수정 / 작업자 열람·인쇄·계량서명) */}
      {/* ==================================================================== */}
      {subTab === 'orders' && (
        <>
          {isAdmin && (
            <Card
              title="🛡️ 새 배합지시서 발행 및 온라인 게시 (관리자 전용)"
              right={<Badge kind="ok">관리자 권한 활성</Badge>}
            >
              <div className="grid g4">
                <Field label="처방">
                  <select value={recipeId} onChange={(e) => setRecipeId(e.target.value)}>
                    {usable.map((r) => (
                      <option key={r.id} value={r.id}>
                        {recipeName(r)} [{db.products.find((p) => p.id === r.productId)?.name}] {r.status === 'draft' ? '(초안)' : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="1배치 수지 투입량 (kg)" hint="이 값으로 나머지 원재료가 phr대로 환산됩니다">
                  <Num value={resinKg} onChange={setResinKg} />
                </Field>
                <Field label="배치 수">
                  <Num value={batches} onChange={(n) => setBatches(Math.max(1, Math.round(n)))} />
                </Field>
                <Field label="작업일">
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              </div>
              <div className="grid g2" style={{ marginTop: 8 }}>
                <Field label="지시서 제목 / 라인 구분 (선택)">
                  <input
                    placeholder="예: 1호기 주간 물탱크 2배치 긴급 지시"
                    value={orderTitle}
                    onChange={(e) => setOrderTitle(e.target.value)}
                  />
                </Field>
                <Field label="현장 전달 메모 (선택)">
                  <input
                    placeholder="예: SM 3파트 보정, 충진제 투입 온도 42℃ 이하 유지"
                    value={orderNote}
                    onChange={(e) => setOrderNote(e.target.value)}
                  />
                </Field>
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn pri" onClick={create} disabled={!recipeId || resinKg <= 0}>
                  📢 지시서 발행 및 온라인 게시
                </button>
                {db.recipes.find((r) => r.id === recipeId)?.status === 'draft' && (
                  <Badge kind="warn">미승인 처방으로 발행됩니다</Badge>
                )}
              </div>
            </Card>
          )}

          <Card title="발행된 배합지시서 목록">
            {db.mixOrders.length === 0 ? (
              <span className="mute">발행된 지시서가 없습니다.</span>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>번호</th>
                      <th>작업일</th>
                      <th>처방 / 제목</th>
                      <th className="r">배치</th>
                      <th>게시자</th>
                      <th>상태</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {db.mixOrders.map((o) => {
                      const r = db.recipes.find((x) => x.id === o.recipeId)
                      return (
                        <tr key={o.id} style={o.id === openId ? { background: '#eff6ff' } : undefined}>
                          <td><b>{o.no}</b></td>
                          <td>{o.date}</td>
                          <td>
                            <b>{r ? recipeName(r) : '-'}</b>
                            {o.title && <div className="mute" style={{ fontSize: 12 }}>{o.title}</div>}
                          </td>
                          <td className="r">{o.batches}</td>
                          <td className="mute" style={{ fontSize: 12 }}>{o.publishedBy || o.worker || '-'}</td>
                          <td>
                            <Badge kind={o.status === 'done' ? 'ok' : o.status === 'mixing' ? 'info' : 'mute'}>
                              {{ issued: '발행', mixing: '배합 중', done: '완료' }[o.status]}
                            </Badge>
                          </td>
                          <td className="row" style={{ justifyContent: 'flex-end' }}>
                            <button className={`btn ${o.id === openId ? 'pri' : ''}`} onClick={() => setOpenId(o.id)}>
                              열기
                            </button>
                            {isAdmin && (
                              <button className="btn dan" onClick={() => deleteOrder(o)}>
                                삭제
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {order && (() => {
            const r = db.recipes.find((x) => x.id === order.recipeId)
            const locked = order.status === 'done'
            const isEditing = isAdmin && editId === order.id && editDraft !== null
            const stepOf = (id: string) => MIX_STEPS.find((s) => s.cats.includes(matOf(db, id)?.cat as MatCat))?.n ?? 99
            const unsignedStep = Math.min(...order.lines.filter((l) => !l.signedAt).map((l) => stepOf(l.materialId)), 99)
            const allSigned = order.lines.every((l) => l.signedAt)
            const hot = (order.maxTempC ?? 0) >= db.settings.fillerTempMaxC
            const over = (order.maxRpm ?? 0) > db.settings.mixRpmMax
            const canFinish = allSigned && (order.initViscPs ?? 0) > 0 && (!hot || order.note.trim().length > 0)
            const addableMats = isEditing && editDraft
              ? db.materials.filter((m) => m.cat !== 'glass' && !editDraft.lines.some((l) => l.materialId === m.id))
              : []

            return (
              <section className="card printable">
                <header>
                  <div className="row" style={{ gap: 10 }}>
                    {db.settings.companyLogo && (
                      <img src={db.settings.companyLogo} alt="logo" style={{ height: 32, maxWidth: 110, objectFit: 'contain' }} />
                    )}
                    <div>
                      <h3>
                        배합 생산 지시서 {order.no}
                        {order.title ? ` — ${order.title}` : ''}
                      </h3>
                      <small className="mute">
                        {db.settings.companyName}
                        {order.publishedBy && ` · 게시: ${order.publishedBy}`}
                        {order.updatedAt && ` (${order.updatedAt.slice(0, 16).replace('T', ' ')})`}
                      </small>
                    </div>
                  </div>
                  <div className="row noprint" style={{ flexWrap: 'wrap' }}>
                    {isAdmin && !isEditing && (
                      <button className="btn" onClick={() => startEditOrder(order)}>
                        ✏️ 지시서 수정 (관리자)
                      </button>
                    )}
                    {isAdmin && locked && !isEditing && (
                      <button className="btn" onClick={() => unlockOrder(order)}>
                        🔓 완료 잠금 해제
                      </button>
                    )}
                    {!isEditing && (
                      <button className="btn pri" onClick={() => window.print()}>
                        🖨️ 지시서 인쇄
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => {
                        setOpenId('')
                        setEditId('')
                        setEditDraft(null)
                      }}
                    >
                      닫기
                    </button>
                  </div>
                </header>

                {/* 관리자 인라인 수정 모드 */}
                {isEditing && editDraft ? (
                  <div className="noprint">
                    <Notice kind="info">
                      <b>관리자 지시서 수정 모드</b>: 지시량(kg), 배치 수, 작업일, 원재료 구성을 수정한 뒤 <b>「☁️ 수정 저장 및 온라인 게시」</b>를 누르면 모든 작업자 화면에 즉시 반영됩니다.
                    </Notice>
                    <div className="grid g4" style={{ marginBottom: 10 }}>
                      <Field label="지시서 제목">
                        <input
                          value={editDraft.title}
                          placeholder="제목 (선택)"
                          onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                        />
                      </Field>
                      <Field label="작업일">
                        <input
                          type="date"
                          value={editDraft.date}
                          onChange={(e) => setEditDraft({ ...editDraft, date: e.target.value })}
                        />
                      </Field>
                      <Field label="1배치 수지 투입량 (kg)">
                        <Num value={editDraft.resinKg} onChange={(n) => setEditDraft({ ...editDraft, resinKg: n })} />
                      </Field>
                      <Field label="배치 수">
                        <Num value={editDraft.batches} onChange={(n) => setEditDraft({ ...editDraft, batches: Math.max(1, Math.round(n)) })} />
                      </Field>
                    </div>
                    <div className="row" style={{ marginBottom: 10 }}>
                      <button className="btn" onClick={() => recalcEditLines(order)}>
                        🔄 처방 비율대로 지시량 자동 재계산
                      </button>
                      <span className="mute" style={{ fontSize: 12 }}>또는 아래 표에서 품목별 지시량(kg)을 직접 수정하세요.</span>
                    </div>

                    <div className="scroll" style={{ marginBottom: 10 }}>
                      <table>
                        <thead>
                          <tr>
                            <th>원재료</th>
                            <th className="r">지시량 (kg)</th>
                            <th>서명 상태</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {editDraft.lines.map((l) => (
                            <tr key={l.materialId}>
                              <td><b>{matLabel(db, l.materialId)}</b></td>
                              <td className="r">
                                <Num
                                  value={l.planKg}
                                  width={110}
                                  onChange={(n) =>
                                    setEditDraft({
                                      ...editDraft,
                                      lines: editDraft.lines.map((x) =>
                                        x.materialId === l.materialId ? { ...x, planKg: n } : x,
                                      ),
                                    })
                                  }
                                />
                              </td>
                              <td className="mute" style={{ fontSize: 12 }}>
                                {l.signedAt ? `${l.signedBy} 서명됨` : '미서명'}
                              </td>
                              <td>
                                <button
                                  className="btn dan"
                                  onClick={() =>
                                    setEditDraft({
                                      ...editDraft,
                                      lines: editDraft.lines.filter((x) => x.materialId !== l.materialId),
                                    })
                                  }
                                >
                                  제거
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {addableMats.length > 0 && (
                      <div className="row" style={{ marginBottom: 10 }}>
                        <span className="mute">원재료 추가:</span>
                        <select
                          value=""
                          onChange={(e) => {
                            if (!e.target.value) return
                            setEditDraft({
                              ...editDraft,
                              lines: [...editDraft.lines, { materialId: e.target.value, planKg: 0 }],
                            })
                          }}
                        >
                          <option value="">선택…</option>
                          {addableMats.map((m) => (
                            <option key={m.id} value={m.id}>{m.name} ({m.grade})</option>
                          ))}
                        </select>
                      </div>
                    )}

                    <Field label="현장 전달 메모 · 비고">
                      <textarea
                        value={editDraft.note}
                        onChange={(e) => setEditDraft({ ...editDraft, note: e.target.value })}
                      />
                    </Field>

                    <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
                      <button
                        className="btn"
                        onClick={() => {
                          setEditId('')
                          setEditDraft(null)
                        }}
                      >
                        취소
                      </button>
                      <button className="btn pri" onClick={() => void saveEditOrder(order)}>
                        ☁️ 수정 저장 및 온라인 게시
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid g4" style={{ marginBottom: 8 }}>
                      <div><span className="mute">품명</span><br /><b>{db.products.find((p) => p.id === r?.productId)?.name}</b></div>
                      <div><span className="mute">처방</span><br /><b>{r ? recipeName(r) : '-'}</b> {r?.status === 'draft' && <Badge kind="warn">미승인</Badge>}</div>
                      <div><span className="mute">작업일 / 배치</span><br /><b>{order.date} / {order.batches} 배치</b></div>
                      <div><span className="mute">필요 유리섬유(참고)</span><br /><b>{fmt(glassKg(order), 1)} kg</b></div>
                    </div>
                    {MIX_STEPS.map((st) => {
                      const ls = order.lines.filter((l) => st.cats.includes(matOf(db, l.materialId)?.cat as MatCat))
                      if (ls.length === 0) return null
                      return (
                        <div key={st.n} style={{ marginBottom: 8 }}>
                          <table>
                            <thead>
                              <tr className="step"><td colSpan={6}>{st.name} <span className="mute">· {st.rpm}</span></td></tr>
                              <tr><th>원재료</th><th className="r">지시량 (kg)</th><th className="r">실제 투입 (kg)</th><th className="r">차이</th><th>서명</th><th></th></tr>
                            </thead>
                            <tbody>
                              {ls.map((l) => {
                                const diff = (l.actualKg ?? 0) - l.planKg
                                const blockedByOrder = st.n > unsignedStep
                                return (
                                  <tr key={l.materialId}>
                                    <td>{matLabel(db, l.materialId)}</td>
                                    <td className="r">{fmt(l.planKg, 2)}</td>
                                    <td className="r">
                                      <Num
                                        value={l.actualKg ?? 0}
                                        disabled={locked || !!l.signedAt}
                                        onChange={(n) =>
                                          patchExec(order.id, (o) => ({
                                            ...o,
                                            status: 'mixing',
                                            lines: o.lines.map((x) => (x.materialId === l.materialId ? { ...x, actualKg: n } : x)),
                                          }))
                                        }
                                      />
                                    </td>
                                    <td className={`r ${l.actualKg && l.planKg > 0 && Math.abs(diff / l.planKg) > 0.02 ? 'bad-text' : 'mute'}`}>
                                      {l.actualKg ? fmt(diff, 2) : '-'}
                                    </td>
                                    <td>{l.signedAt ? `${l.signedBy} ${l.signedAt.slice(11, 16)}` : <span className="mute">미서명</span>}</td>
                                    <td className="noprint">
                                      {!l.signedAt && (
                                        <button
                                          className="btn pri"
                                          disabled={locked || noUser || !(l.actualKg && l.actualKg > 0) || blockedByOrder}
                                          title={blockedByOrder ? '앞 단계 원재료를 먼저 서명하세요' : noUser ? '상단에 작업자 이름을 입력하세요' : ''}
                                          onClick={() =>
                                            patchExec(
                                              order.id,
                                              (o) => ({
                                                ...o,
                                                lines: o.lines.map((x) =>
                                                  x.materialId === l.materialId
                                                    ? { ...x, signedBy: db.user, signedAt: new Date().toISOString() }
                                                    : x,
                                                ),
                                              }),
                                              { action: '투입 서명', detail: `${order.no} ${matOf(db, l.materialId)?.grade} ${l.actualKg}kg` },
                                            )
                                          }
                                        >
                                          서명
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )
                    })}
                    <div className="grid g4">
                      <Field label="충진제 투입 중 최고 온도 (℃)">
                        <Num value={order.maxTempC ?? 0} disabled={locked} onChange={(n) => patchExec(order.id, (o) => ({ ...o, maxTempC: n }))} />
                      </Field>
                      <Field label="최고 교반 RPM">
                        <Num value={order.maxRpm ?? 0} disabled={locked} onChange={(n) => patchExec(order.id, (o) => ({ ...o, maxRpm: n }))} />
                      </Field>
                      <Field label="초기 점도 (PS)">
                        <Num value={order.initViscPs ?? 0} disabled={locked} onChange={(n) => patchExec(order.id, (o) => ({ ...o, initViscPs: n }))} />
                      </Field>
                      <Field label="점도 측정 온도 (℃)">
                        <Num value={order.initViscTempC ?? 0} disabled={locked} onChange={(n) => patchExec(order.id, (o) => ({ ...o, initViscTempC: n }))} />
                      </Field>
                    </div>
                    {hot && (
                      <Notice kind="bad">
                        충진제 투입 중 {db.settings.fillerTempMaxC}℃ 이상입니다. 냉각 조치 내용을 비고에 기록해야 완료할 수 있습니다.
                      </Notice>
                    )}
                    {over && <Notice kind="warn">교반 RPM이 최대 {db.settings.mixRpmMax} RPM을 넘었습니다.</Notice>}
                    <Field label="비고·특이사항">
                      <textarea value={order.note} disabled={locked} onChange={(e) => patchExec(order.id, (o) => ({ ...o, note: e.target.value }))} />
                    </Field>
                    <div className="row noprint" style={{ marginTop: 8 }}>
                      <button
                        className="btn pri"
                        disabled={locked || !canFinish}
                        onClick={() =>
                          patchExec(order.id, (o) => ({ ...o, status: 'done' }), { action: '배합 완료', detail: order.no })
                        }
                      >
                        배합 완료 처리
                      </button>
                      {!locked && !canFinish && (
                        <span className="mute">완료 조건: 모든 원재료 서명, 초기 점도 입력{hot ? ', 고온 조치 기록' : ''}</span>
                      )}
                      {locked && <Badge kind="ok">완료됨</Badge>}
                    </div>
                  </>
                )}
              </section>
            )
          })()}
        </>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: 배합지시서 파일함 (관리자 PDF·이미지·엑셀 업로드 / 전사 열람·인쇄) */}
      {/* ==================================================================== */}
      {subTab === 'files' && (
        <>
          {!cloud.configured && (
            <Notice kind="info">
              현재 <b>로컬 파일함 모드</b>입니다. 관리자로 로그인하면 이 브라우저에 PDF·이미지·엑셀 배합지시서를 즉시 올리고 열람/인쇄할 수 있습니다. 다른 PC/태블릿과 실시간 공유하려면 클라우드를 연결하세요.{' '}
              <button className="btn" style={{ marginLeft: 8 }} onClick={() => openLoginModal('config')}>
                ☁️ Supabase 클라우드 연결
              </button>
            </Notice>
          )}

          {isAdmin && (
            <Card
              title={`📤 배합지시서 파일 ${cloud.configured ? '온라인' : '로컬'} 업로드 (관리자 전용 · PDF / 이미지 / 엑셀)`}
              right={<Badge kind="ok">{cloud.configured ? '클라우드 업로드 활성' : '로컬 저장소 업로드 활성'}</Badge>}
            >
              {uploadMsg && <Notice kind={uploadMsg.kind === 'ok' ? 'info' : 'bad'}>{uploadMsg.text}</Notice>}
              <form onSubmit={handleUploadSheet}>
                <div
                  className={`upload-dropzone ${dragOver ? 'over' : ''} ${selFile ? 'has-file' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOver(true)
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDragOver(false)
                    const f = e.dataTransfer.files?.[0] ?? null
                    pickFile(f)
                  }}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv"
                    hidden
                    onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
                  />
                  {selFile ? (
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 15, color: '#1d4ed8' }}>📎 {selFile.name}</div>
                      <div className="mute" style={{ fontSize: 12.5, marginTop: 3 }}>
                        크기: {formatBytes(selFile.size)} · 클릭하여 다른 파일로 변경
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14.5 }}>
                        여기로 배합지시서 파일을 끌어다 놓거나 클릭해서 선택하세요
                      </div>
                      <div className="mute" style={{ fontSize: 12, marginTop: 4 }}>
                        지원 형식: PDF, PNG, JPG, WEBP, XLSX, XLS, CSV (최대 20MB)
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid g4" style={{ marginTop: 12 }}>
                  <Field label="문서 제목 *">
                    <input
                      required
                      placeholder="예: 물탱크 BEST 2배치 배합지시서"
                      value={fTitle}
                      onChange={(e) => setFTitle(e.target.value)}
                    />
                  </Field>
                  <Field label="지시서 번호 (선택)">
                    <input
                      placeholder="예: MX-261214-01"
                      value={fMixNo}
                      onChange={(e) => setFMixNo(e.target.value)}
                    />
                  </Field>
                  <Field label="관련 처방명">
                    <input
                      list="smc-recipe-names"
                      placeholder="예: 물탱크 BEST v1"
                      value={fRecipe}
                      onChange={(e) => setFRecipe(e.target.value)}
                    />
                    <datalist id="smc-recipe-names">
                      {usable.map((r) => (
                        <option key={r.id} value={recipeName(r)} />
                      ))}
                    </datalist>
                  </Field>
                  <Field label="작업일">
                    <input type="date" value={fDate} onChange={(e) => setFDate(e.target.value)} />
                  </Field>
                </div>

                <div className="grid g4" style={{ marginTop: 8, alignItems: 'end' }}>
                  <Field label="배치 수">
                    <Num value={fBatches} onChange={(n) => setFBatches(Math.max(0.5, n))} />
                  </Field>
                  <div style={{ gridColumn: 'span 2' }}>
                    <Field label="현장 전달 메모 (선택)">
                      <input
                        placeholder="예: 1호기 배합실 출력용 · 증점제 1.6phr 적용"
                        value={fNote}
                        onChange={(e) => setFNote(e.target.value)}
                      />
                    </Field>
                  </div>
                  <label className="row" style={{ cursor: 'pointer', fontSize: 13, paddingBottom: 8 }}>
                    <input type="checkbox" checked={fPinned} onChange={(e) => setFPinned(e.target.checked)} />
                    <span><b>📌 상단 고정</b> (현장 공지)</span>
                  </label>
                </div>

                <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                  <button className="btn pri" type="submit" disabled={!selFile || uploading}>
                    {uploading ? '⏳ 업로드 중...' : cloud.configured ? '☁️ 배합지시서 온라인 업로드' : '💾 배합지시서 파일 등록'}
                  </button>
                </div>
              </form>
            </Card>
          )}

          <Card
            title={`온라인 배합지시서 파일 목록 (${filteredSheets.length}건)`}
            right={
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <input
                  style={{ width: 200 }}
                  placeholder="제목·처방·번호·메모 검색..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}>
                  <option value="all">전체 형식</option>
                  <option value="pdf">PDF 문서</option>
                  <option value="image">이미지</option>
                  <option value="excel">엑셀 / CSV</option>
                </select>
              </div>
            }
          >
            {filteredSheets.length === 0 ? (
              <div className="mute" style={{ padding: '16px 4px' }}>
                등록된 배합지시서 파일이 없습니다. 관리자로 로그인해 PDF·이미지·엑셀 배합지시서를 업로드하세요.
              </div>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>구분</th>
                      <th>배합지시서 제목 / 파일명</th>
                      <th>작업일 · 배치</th>
                      <th>처방 / 번호</th>
                      <th>게시자 · 시각</th>
                      <th>열람 / 다운로드</th>
                      {isAdmin && <th>관리</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSheets.map((s) => {
                      const kind = sheetKind(s)
                      const fileUrl = getMixSheetUrl(s.storage_path)
                      return (
                        <tr key={s.id} style={s.is_pinned ? { background: '#fffbeb' } : undefined}>
                          <td>
                            <div className="row" style={{ gap: 4 }}>
                              {s.is_pinned && <Badge kind="warn">📌 고정</Badge>}
                              <Badge kind={kind === 'pdf' ? 'bad' : kind === 'image' ? 'info' : 'ok'}>
                                {kind === 'pdf' ? 'PDF' : kind === 'image' ? 'IMG' : 'EXCEL'}
                              </Badge>
                            </div>
                          </td>
                          <td>
                            <b>{s.title}</b>
                            <div className="mute" style={{ fontSize: 12 }}>
                              {s.file_name} ({formatBytes(s.file_size)})
                            </div>
                            {s.note && <div style={{ fontSize: 12, color: '#1e40af', marginTop: 2 }}>📝 {s.note}</div>}
                          </td>
                          <td>
                            <div>{s.work_date || '-'}</div>
                            <div className="mute" style={{ fontSize: 12 }}>{s.batches} 배치</div>
                          </td>
                          <td>
                            <div>{s.recipe_name || '-'}</div>
                            {s.mix_no && <div className="mute" style={{ fontSize: 12 }}>{s.mix_no}</div>}
                          </td>
                          <td className="mute" style={{ fontSize: 12 }}>
                            <div><b>{s.uploaded_by || '관리자'}</b></div>
                            <div>{s.uploaded_at.slice(0, 16).replace('T', ' ')}</div>
                          </td>
                          <td>
                            <div className="row">
                              {(kind === 'pdf' || kind === 'image') && (
                                <button className="btn pri" onClick={() => setPreviewSheet(s)}>
                                  👁️ 보기/인쇄
                                </button>
                              )}
                              <a
                                className="btn"
                                href={fileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                download={s.file_name}
                                style={{ textDecoration: 'none' }}
                              >
                                📥 다운로드
                              </a>
                            </div>
                          </td>
                          {isAdmin && (
                            <td>
                              <div className="row">
                                <button
                                  className="btn"
                                  title={s.is_pinned ? '고정 해제' : '상단 고정'}
                                  onClick={() => void updateMixSheetMeta(s.id, { is_pinned: !s.is_pinned })}
                                >
                                  {s.is_pinned ? '고정해제' : '📌고정'}
                                </button>
                                <button className="btn" onClick={() => setEditingSheet(s)}>
                                  수정
                                </button>
                                <button
                                  className="btn dan"
                                  onClick={() => {
                                    if (confirm(`「${s.title}」 파일을 온라인에서 영구 삭제할까요?`)) {
                                      void deleteMixSheetFile(s)
                                    }
                                  }}
                                >
                                  삭제
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {/* 미리보기 모달 (PDF & 이미지) */}
      {previewSheet && (
        <div className="modal-backdrop noprint" onClick={() => setPreviewSheet(null)}>
          <div className="modal-card modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>📄 {previewSheet.title}</h3>
                <div className="mute" style={{ fontSize: 12.5 }}>
                  {previewSheet.file_name} · 작업일 {previewSheet.work_date || '-'} · 게시자 {previewSheet.uploaded_by || '관리자'}
                </div>
              </div>
              <div className="row">
                <a
                  className="btn pri"
                  href={getMixSheetUrl(previewSheet.storage_path)}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  🖨️ 새 창에서 열기 / 인쇄
                </a>
                <a
                  className="btn"
                  href={getMixSheetUrl(previewSheet.storage_path)}
                  download={previewSheet.file_name}
                  style={{ textDecoration: 'none' }}
                >
                  📥 다운로드
                </a>
                <button className="btn" onClick={() => setPreviewSheet(null)}>닫기</button>
              </div>
            </div>
            {previewSheet.note && <Notice kind="info">현장 전달 메모: {previewSheet.note}</Notice>}
            <div className="preview-stage">
              {sheetKind(previewSheet) === 'pdf' ? (
                <iframe
                  src={getMixSheetUrl(previewSheet.storage_path)}
                  title={previewSheet.title}
                  style={{ width: '100%', height: '72vh', border: '1px solid var(--line)', borderRadius: 8 }}
                />
              ) : (
                <img
                  src={getMixSheetUrl(previewSheet.storage_path)}
                  alt={previewSheet.title}
                  style={{ maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 8 }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* 관리자 전용: 배합지시서 파일 메타 정보 수정 모달 */}
      {isAdmin && editingSheet && (
        <div className="modal-backdrop noprint" onClick={() => setEditingSheet(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>✏️ 배합지시서 파일 정보 수정</h3>
              <button className="btn" onClick={() => setEditingSheet(null)}>닫기</button>
            </div>
            <div style={{ display: 'grid', gap: 10 }}>
              <Field label="문서 제목">
                <input
                  value={editingSheet.title}
                  onChange={(e) => setEditingSheet({ ...editingSheet, title: e.target.value })}
                />
              </Field>
              <div className="grid g2">
                <Field label="지시서 번호">
                  <input
                    value={editingSheet.mix_no}
                    onChange={(e) => setEditingSheet({ ...editingSheet, mix_no: e.target.value })}
                  />
                </Field>
                <Field label="관련 처방명">
                  <input
                    value={editingSheet.recipe_name}
                    onChange={(e) => setEditingSheet({ ...editingSheet, recipe_name: e.target.value })}
                  />
                </Field>
              </div>
              <div className="grid g2">
                <Field label="작업일">
                  <input
                    type="date"
                    value={editingSheet.work_date}
                    onChange={(e) => setEditingSheet({ ...editingSheet, work_date: e.target.value })}
                  />
                </Field>
                <Field label="배치 수">
                  <Num
                    value={editingSheet.batches}
                    onChange={(n) => setEditingSheet({ ...editingSheet, batches: Math.max(0.5, n) })}
                  />
                </Field>
              </div>
              <Field label="현장 전달 메모">
                <textarea
                  value={editingSheet.note}
                  onChange={(e) => setEditingSheet({ ...editingSheet, note: e.target.value })}
                />
              </Field>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn" onClick={() => setEditingSheet(null)}>취소</button>
              <button
                className="btn pri"
                onClick={async () => {
                  try {
                    await updateMixSheetMeta(editingSheet.id, {
                      title: editingSheet.title,
                      mix_no: editingSheet.mix_no,
                      recipe_name: editingSheet.recipe_name,
                      work_date: editingSheet.work_date,
                      batches: editingSheet.batches,
                      note: editingSheet.note,
                    })
                    setEditingSheet(null)
                  } catch (err) {
                    alert((err as Error).message)
                  }
                }}
              >
                💾 수정 저장
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
