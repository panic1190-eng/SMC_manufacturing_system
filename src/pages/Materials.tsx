import { Badge, Card, Num } from '../ui'
import { updateMaster, uid, useDB } from '../store'
import type { MatCat, Material } from '../types'
import { useIsAdmin } from '../cloud'
import { AdminGuardBanner } from '../components/AdminModal'

export const CAT_LABEL: Record<MatCat, string> = {
  resin: '수지', lpa: '저수축제', sm: '희석제(SM)', additive: '첨가제', inhibitor: '중합금지제',
  initiator: '경화제·증점조절', release: '이형제', pe: 'PE 파우더', filler: '충진제', thickener: '증점제', color: '조색제', glass: '유리섬유',
}

export default function Materials() {
  const db = useDB()
  const isAdmin = useIsAdmin()
  const used = new Set(db.recipes.flatMap((r) => r.lines.map((l) => l.materialId)))

  const patch = (id: string, p: Partial<Material>) => {
    if (!isAdmin) return
    updateMaster((d) => ({ ...d, materials: d.materials.map((m) => (m.id === id ? { ...m, ...p } : m)) }), {
      action: '원재료 수정',
      detail: `${db.materials.find((m) => m.id === id)?.grade}: ${Object.entries(p).map(([k, v]) => `${k}=${v}`).join(', ')}`,
    })
  }

  const add = () => {
    if (!isAdmin) return
    updateMaster((d) => ({
      ...d,
      materials: [...d.materials, { id: uid('m'), cat: 'additive', name: '새 원재료', grade: '새 규격', density: 1, price: 0 }],
    }), { action: '원재료 추가', detail: '새 원재료' })
  }

  return (
    <>
      <AdminGuardBanner message="원재료 단가·비중·규격 추가 및 수정은 관리자만 가능합니다. 일반 작업자는 조회만 가능합니다." />
      <p className="mute">비중·단가는 여기 한 곳에서만 관리하고, 처방·설정값 계산·원가가 모두 이 값을 참조합니다.</p>
      <Card
        title="원재료 마스터"
        right={isAdmin ? <button className="btn pri" onClick={add}>원재료 추가</button> : <Badge kind="mute">🔒 읽기 전용</Badge>}
      >
        <div className="scroll">
          <table>
            <thead>
              <tr><th>구분</th><th>품명</th><th>규격</th><th className="r">비중 (g/cm³)</th><th className="r">단가 (원/kg)</th><th>비고</th><th></th></tr>
            </thead>
            <tbody>
              {db.materials.map((m) => (
                <tr key={m.id}>
                  <td>
                    <select value={m.cat} disabled={!isAdmin} onChange={(e) => patch(m.id, { cat: e.target.value as MatCat })}>
                      {Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </td>
                  <td><input value={m.name} disabled={!isAdmin} onChange={(e) => patch(m.id, { name: e.target.value })} /></td>
                  <td><input value={m.grade} disabled={!isAdmin} onChange={(e) => patch(m.id, { grade: e.target.value })} /></td>
                  <td className="r"><Num value={m.density} disabled={!isAdmin} onChange={(n) => patch(m.id, { density: n })} /></td>
                  <td className="r"><Num value={m.price} disabled={!isAdmin} onChange={(n) => patch(m.id, { price: n })} /></td>
                  <td className="mute">{m.note}</td>
                  <td>
                    {isAdmin && (
                      <button
                        className="btn dan"
                        disabled={used.has(m.id)}
                        title={used.has(m.id) ? '처방에서 사용 중이라 삭제할 수 없습니다' : ''}
                        onClick={() => updateMaster((d) => ({ ...d, materials: d.materials.filter((x) => x.id !== m.id) }), { action: '원재료 삭제', detail: m.grade })}
                      >삭제</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}
