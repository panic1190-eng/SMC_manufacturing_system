import { useState } from 'react'
import { Badge, Card, Field, Notice, Num } from '../ui'
import { updateField, useDB } from '../store'
import { addMonths, dateOnly, fmt, lotState, nextLotNo, today } from '../util'
import type { SheetLot } from '../types'
import { buildLabelQrPayload } from '../qrcode'
import QrCode from '../components/QrCode'

interface LabelData {
  productCode: string
  lotNo: string
  prodDate: string
  expiryDate: string
  gfPct: number
  grossKg: number
  netKg: number
  note?: string
}

export default function Lots() {
  const db = useDB()
  const [printId, setPrintId] = useState('')
  const [printCustom, setPrintCustom] = useState(false)
  const [showQr, setShowQr] = useState(true)
  const [reasons, setReasons] = useState<Record<string, string>>({})

  // 직접 입력 QR 라벨 발행기 상태
  const initDate = today()
  const [custom, setCustom] = useState<LabelData>(() => ({
    productCode: db.products[0]?.code ?? 'SMCSHEETWTR33',
    lotNo: nextLotNo(db, initDate),
    prodDate: initDate,
    expiryDate: dateOnly(addMonths(`${initDate}T00:00:00.000Z`, db.settings.shelfMonths)),
    gfPct: 31.9,
    grossKg: 755,
    netKg: 740,
    note: '',
  }))

  const noUser = !db.user.trim()
  const lots = [...db.lots].sort((a, b) => a.producedAt.localeCompare(b.producedAt)) // FIFO: 오래된 순
  const stock = lots.filter((l) => !l.released)
  const printLot = db.lots.find((l) => l.id === printId)

  const release = (l: SheetLot, reason: string) =>
    updateField(
      (d) => ({ ...d, lots: d.lots.map((x) => (x.id === l.id ? { ...x, released: true, note: reason ? `FIFO 예외: ${reason}` : x.note } : x)) }),
      { id: `lot:${l.id}`, recordType: 'sheet_lot', getPayload: (d) => d.lots.find((x) => x.id === l.id) },
      { action: '출고 처리', detail: `${l.lotNo}${reason ? ` (FIFO 예외: ${reason})` : ''}` },
    )

  const activeLabelData: LabelData | null = printLot
    ? {
        productCode: printLot.productCode,
        lotNo: printLot.lotNo,
        prodDate: dateOnly(printLot.producedAt),
        expiryDate: dateOnly(addMonths(printLot.producedAt, db.settings.shelfMonths)),
        gfPct: printLot.gfPct,
        grossKg: printLot.grossKg,
        netKg: printLot.netKg,
        note: printLot.note,
      }
    : printCustom
      ? custom
      : null

  const Label = ({ d }: { d: LabelData }) => {
    const qrPayload = buildLabelQrPayload({
      lotNo: d.lotNo,
      productCode: d.productCode,
      prodDate: d.prodDate,
      expiryDate: d.expiryDate,
      gfPct: d.gfPct,
      grossKg: Math.round(d.grossKg),
      netKg: Math.round(d.netKg),
      company: db.settings.siteCode || db.settings.companyName,
    })
    return (
      <div className="label" style={{ width: 520, maxWidth: '100%' }}>
        <div className="t" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          {db.settings.companyLogo && (
            <img src={db.settings.companyLogo} alt="logo" style={{ height: 22, maxWidth: 80, objectFit: 'contain' }} />
          )}
          <span>PRODUCT LABEL</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: showQr ? '1fr 122px' : '1fr' }}>
          <div>
            <div className="lr" style={{ gridTemplateColumns: '1.3fr 1fr 1fr' }}>
              <div><small>품명 PRODUCT NAME</small><b>{d.productCode}</b></div>
              <div><small>생산일자 DATE</small><b>{d.prodDate}</b></div>
              <div><small>사용기한 EXPIRY DATE</small><b style={{ color: '#b91c1c' }}>{d.expiryDate}</b></div>
            </div>
            <div className="lr" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
              <div><small>LOT NO.</small><b style={{ fontSize: 13 }}>{d.lotNo}</b></div>
              <div><small>유리섬유 함량 GF (%)</small><b>{d.gfPct} %</b></div>
            </div>
            <div className="lr" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div><small>총 중량 GROSS (Kg)</small><b>{fmt(d.grossKg, 0)}</b></div>
              <div><small>실 중량 NET (Kg)</small><b>{fmt(d.netKg, 0)}</b></div>
            </div>
          </div>
          {showQr && (
            <div
              style={{
                borderLeft: '1px solid #0f172a',
                borderBottom: '1px solid #0f172a',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '6px 6px 4px',
                background: '#ffffff',
              }}
            >
              <QrCode value={qrPayload} size={104} title={`LOT ${d.lotNo} QR`} />
              <div style={{ fontSize: 9, fontWeight: 800, marginTop: 3, letterSpacing: '0.02em', textAlign: 'center', color: '#0f172a' }}>
                {d.lotNo}
              </div>
              <div style={{ fontSize: 8.5, color: '#475569', textAlign: 'center' }}>
                EXP {d.expiryDate}
              </div>
            </div>
          )}
        </div>
        <div style={{ padding: '6px 10px', fontSize: 11 }}>
          <small>특이사항 REMARKS · {db.settings.companyName}</small>
          * 직사광선 금지 Keep out of direct sunlight &nbsp;|&nbsp; * 냉암소 보관 Store in a cool, dark place (Max. 25°C)
          {d.note && <div style={{ marginTop: 2, fontWeight: 600 }}>비고: {d.note}</div>}
        </div>
      </div>
    )
  }

  return (
    <>
      <Card title="로트 재고 (오래된 로트가 위 · FIFO 선입선출)">
        {lots.length === 0 ? <span className="mute">생산일지를 마감하면 로트가 자동 등록됩니다.</span> : (
          <div className="scroll">
            <table>
              <thead><tr><th>LOT</th><th>생산일시</th><th className="r">경과(시간)</th><th className="r">GF %</th><th className="r">실중량 (kg)</th><th>사용기한</th><th>상태</th><th>출고</th><th>QR 라벨</th></tr></thead>
              <tbody>
                {lots.map((l) => {
                  const s = lotState(l, db.settings)
                  const olderAvailable = stock.some((o) => o.id !== l.id && o.producedAt < l.producedAt && lotState(o, db.settings).state !== '만료' && lotState(o, db.settings).state !== '숙성중')
                  const kind = { 숙성중: 'info', 사용가능: 'ok', 만료임박: 'warn', 만료: 'bad', 출고완료: 'mute' }[s.state] as 'ok'
                  const blocked = s.state === '숙성중' || s.state === '만료'
                  const reason = reasons[l.id] ?? ''
                  return (
                    <tr key={l.id}>
                      <td><b>{l.lotNo}</b></td>
                      <td>{l.producedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td className="r">{fmt(s.ageH, 1)}</td>
                      <td className="r">{l.gfPct}</td>
                      <td className="r">{fmt(l.netKg, 1)}</td>
                      <td>{dateOnly(s.expiry)}</td>
                      <td><Badge kind={kind}>{s.state}</Badge>{s.state === '숙성중' && <span className="mute"> {db.settings.matureMinH}시간 후</span>}</td>
                      <td>
                        {!l.released && (
                          <div className="row">
                            {olderAvailable && !blocked && <input placeholder="더 오래된 로트가 있음: 사유" value={reason} onChange={(e) => setReasons({ ...reasons, [l.id]: e.target.value })} />}
                            <button className="btn" disabled={noUser || blocked || (olderAvailable && !reason.trim())} onClick={() => release(l, olderAvailable ? reason : '')}>출고</button>
                          </div>
                        )}
                        {l.released && l.note && <span className="mute">{l.note}</span>}
                      </td>
                      <td>
                        <button
                          className="btn pri"
                          onClick={() => {
                            setPrintCustom(false)
                            setPrintId(l.id)
                          }}
                        >
                          🏷️ QR 라벨
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <Notice kind="info">숙성 {db.settings.matureMinH}시간 이전 또는 사용기한이 지난 로트는 출고할 수 없습니다. 선입선출을 건너뛰면 사유가 필요합니다.</Notice>
      </Card>

      <Card
        title="🏷️ QR 완제품 라벨 직접 생성기 (LOT · 사용기한 · 중량 즉시 발행)"
        right={
          <button
            className="btn pri"
            onClick={() => {
              setPrintId('')
              setPrintCustom(true)
            }}
          >
            🖨️ QR 라벨 미리보기 / 인쇄
          </button>
        }
      >
        <div className="grid g4">
          <Field label="품명 코드 (PRODUCT NAME)">
            <input
              list="smc-product-codes"
              value={custom.productCode}
              onChange={(e) => setCustom({ ...custom, productCode: e.target.value })}
            />
            <datalist id="smc-product-codes">
              {db.products.map((p) => (
                <option key={p.id} value={p.code}>{p.name}</option>
              ))}
            </datalist>
          </Field>
          <Field label="LOT NO.">
            <input value={custom.lotNo} onChange={(e) => setCustom({ ...custom, lotNo: e.target.value })} />
          </Field>
          <Field label="생산일자 (DATE)">
            <input
              type="date"
              value={custom.prodDate}
              onChange={(e) => {
                const d = e.target.value
                const exp = d ? dateOnly(addMonths(`${d}T00:00:00.000Z`, db.settings.shelfMonths)) : custom.expiryDate
                setCustom({ ...custom, prodDate: d, expiryDate: exp })
              }}
            />
          </Field>
          <Field label={`사용기한 (기본 +${db.settings.shelfMonths}개월)`}>
            <input
              type="date"
              value={custom.expiryDate}
              onChange={(e) => setCustom({ ...custom, expiryDate: e.target.value })}
            />
          </Field>
        </div>
        <div className="grid g4" style={{ marginTop: 8 }}>
          <Field label="유리섬유 함량 GF (%)"><Num value={custom.gfPct} onChange={(n) => setCustom({ ...custom, gfPct: n })} /></Field>
          <Field label="총 중량 GROSS (Kg)"><Num value={custom.grossKg} onChange={(n) => setCustom({ ...custom, grossKg: n })} /></Field>
          <Field label="실 중량 NET (Kg)"><Num value={custom.netKg} onChange={(n) => setCustom({ ...custom, netKg: n })} /></Field>
          <Field label="비고 (선택)"><input placeholder="예: 1호기 출고용" value={custom.note ?? ''} onChange={(e) => setCustom({ ...custom, note: e.target.value })} /></Field>
        </div>
      </Card>

      {activeLabelData && (
        <section className="card printable">
          <header>
            <h3>완제품 QR 라벨 — {activeLabelData.lotNo}</h3>
            <div className="row noprint">
              <label className="row" style={{ fontSize: 13, cursor: 'pointer', marginRight: 6 }}>
                <input type="checkbox" checked={showQr} onChange={(e) => setShowQr(e.target.checked)} />
                <span>QR 코드 포함</span>
              </label>
              <button className="btn pri" onClick={() => window.print()}>🖨️ 인쇄 (2매)</button>
              <button
                className="btn"
                onClick={() => {
                  setPrintId('')
                  setPrintCustom(false)
                }}
              >
                닫기
              </button>
            </div>
          </header>
          <Label d={activeLabelData} />
          <div className="mute noprint" style={{ margin: '10px 0' }}>✂ 절취선 — 아래는 같은 라벨 1매 더</div>
          <Label d={activeLabelData} />
          {showQr && (
            <div className="noprint" style={{ marginTop: 12, padding: '10px 12px', background: '#f8fafc', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12 }}>
              <b>📱 스마트폰/스캐너 QR 인식 데이터 미리보기:</b>
              <pre style={{ margin: '6px 0 0', fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap', color: '#1e293b' }}>
                {buildLabelQrPayload({
                  lotNo: activeLabelData.lotNo,
                  productCode: activeLabelData.productCode,
                  prodDate: activeLabelData.prodDate,
                  expiryDate: activeLabelData.expiryDate,
                  gfPct: activeLabelData.gfPct,
                  grossKg: Math.round(activeLabelData.grossKg),
                  netKg: Math.round(activeLabelData.netKg),
                  company: db.settings.siteCode || db.settings.companyName,
                })}
              </pre>
            </div>
          )}
        </section>
      )}
    </>
  )
}
