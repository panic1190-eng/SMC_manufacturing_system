import type { DB, Material, Product, Recipe, Settings, MachineProfile, SettingRun, MixOrder, ProductionRun, SheetLot } from '../types'
import { computeSetting, ENGINE_VERSION, glassFraction, pasteSG, scaleRecipe } from '../engine/calc'

// 원본: 물탱크 배합(비중·단가), 설정값 계산 3번 표(비중), SMC_Calculation(밀도)
export const SEED_MATERIALS: Material[] = [
  { id: 'm-resin', cat: 'resin', name: '불포화수지', grade: 'SC-637S', density: 1.1, price: 2700 },
  { id: 'm-ps', cat: 'lpa', name: '저수축제', grade: 'PS40', density: 1.0, price: 2500 },
  { id: 'm-sm', cat: 'sm', name: '희석제', grade: 'SM', density: 0.91, price: 3600 },
  { id: 'm-k972', cat: 'additive', name: '분리방지제', grade: 'K972', density: 1.02, price: 22500 },
  { id: 'm-k996', cat: 'additive', name: '분산제', grade: 'K996', density: 1.04, price: 15300 },
  { id: 'm-109n', cat: 'inhibitor', name: '중합금지제', grade: 'CBA109N', density: 0.91, price: 4100 },
  { id: 'm-tbpb', cat: 'initiator', name: '경화제', grade: 'TBPB', density: 1.04, price: 6000 },
  { id: 'm-308', cat: 'initiator', name: '초기 증점조절제', grade: 'CBA308S', density: 0.98, price: 8400, note: '단가는 물탱크 배합 시트의 이름 없는 행(8,400)을 가정. 확인 필요' },
  { id: 'm-fhp', cat: 'pe', name: '저수축제(PE 파우더)', grade: 'FHP05040', density: 0.96, price: 4000 },
  { id: 'm-zn', cat: 'release', name: '이형제', grade: 'HI-FLOW', density: 1.1, price: 3500 },
  { id: 'm-caco3', cat: 'filler', name: '충진제', grade: 'CaCO3', density: 2.7, price: 100 },
  { id: 'm-mgo', cat: 'thickener', name: '증점제', grade: 'MGO-813', density: 1.5, price: 5360 },
  { id: 'm-color', cat: 'color', name: '조색제', grade: 'GRAY(9098)', density: 2.05, price: 5149 },
  { id: 'm-glass', cat: 'glass', name: '유리섬유', grade: '4800TEX', density: 2.54, price: 1050 },
]

const L = (
  resin: number, ps: number, sm: number, k972: number, k996: number, c109: number, tbpb: number,
  c308: number, fhp: number, zn: number, caco3: number, mgo: number, color: number, glass: number,
) => [
  { materialId: 'm-resin', phr: resin }, { materialId: 'm-ps', phr: ps }, { materialId: 'm-sm', phr: sm },
  { materialId: 'm-k972', phr: k972 }, { materialId: 'm-k996', phr: k996 }, { materialId: 'm-109n', phr: c109 },
  { materialId: 'm-tbpb', phr: tbpb }, { materialId: 'm-308', phr: c308 }, { materialId: 'm-fhp', phr: fhp },
  { materialId: 'm-zn', phr: zn }, { materialId: 'm-caco3', phr: caco3 }, { materialId: 'm-mgo', phr: mgo },
  { materialId: 'm-color', phr: color }, { materialId: 'm-glass', phr: glass },
]

export const SEED_PRODUCTS: Product[] = [
  { id: 'p-tank', code: 'SMCSHEETWTR33', name: 'SMC 물탱크용', arealKgM2: 4.6, widthMm: 1100, note: '생산일지·라벨 기준(GF 32~33% 표준)' },
  { id: 'p-manhole', code: 'SMCMANHOLE-C250', name: 'SMC 맨홀 C250 (MANHOLE)', arealKgM2: 4.74, widthMm: 930, note: '하영 SMC-1.xlsx SMC_Calculation (TEST) 기준 (GF 32%)' },
  { id: 'p-gen40', code: 'SMCSHEET-GEN40', name: 'SMC 일반성형용 (GF 40% / 32.5%)', arealKgM2: 4.0, widthMm: 1000, note: 'Doctor Blade Flow Rate Calculator 기준' },
]

const now = new Date().toISOString()
const base = { version: 1, status: 'draft' as const, createdAt: now, reason: '엑셀(물탱크 배합)에서 이관. 현행 승인 처방 확정 전' }
const baseCalc = { version: 1, status: 'draft' as const, createdAt: now, reason: '엑셀(SMC_Calculation / Doctor Blade 계산기)에서 이관' }

// ★ 물탱크 BEST 표준배합 (황금처방) + 엑셀 원본 9개 처방
export const SEED_RECIPES: Recipe[] = [
  {
    id: 'r-tank-best',
    productId: 'p-tank',
    family: '★ 물탱크 BEST 표준배합 (황금처방)',
    version: 1,
    status: 'approved',
    approvedBy: '기술연구소장',
    approvedAt: now,
    createdAt: now,
    reason: '1배치(수지 350kg) 전 원재료 무오차 정수(kg) 계량 · 함침율 99%(GF 31.91%) · 내수압/무수축/무크랙 최적 황금처방',
    lines: L(70, 30, 7.0, 1.0, 1.2, 1.4, 1.2, 1.2, 5.0, 5.0, 175.0, 1.6, 3.4, 142.0),
  },
  { ...base, id: 'r-tank-1', productId: 'p-tank', family: '물탱크', lines: L(70, 30, 7.5, 1, 1, 1.5, 1.2, 1.5, 5, 5, 170, 1.5, 4, 148) },
  { ...base, id: 'r-tank-2', productId: 'p-tank', family: '물탱크2', lines: L(70, 30, 7.5, 1, 1, 1.7, 1.2, 1, 5, 5, 170, 2.2, 3.5, 126) },
  { ...base, id: 'r-ysacc-1', productId: 'p-tank', family: 'YSACC1', lines: L(65, 35, 7, 1.2, 0, 0.4, 1.2, 0, 4, 4, 185, 1.2, 1.1, 132) },
  { ...base, id: 'r-ysacc-2', productId: 'p-tank', family: 'YSACC2', lines: L(66, 20, 15.12, 0.4, 0, 1.3, 1, 0, 5.75, 6.5, 185, 3.8, 1.1, 132) },
  { ...base, id: 'r-tank-al', productId: 'p-tank', family: '물탱크 (AL열 7배치)', lines: L(70, 30, 1.114, 0.5, 1.5, 0.243, 0.143, 0.214, 0.714, 0.929, 26.429, 2.68, 2.5, 18.857) },
  { ...baseCalc, id: 'r-manhole-1', productId: 'p-manhole', family: 'MANHOLE C250 (TEST)', lines: L(70, 30, 6.545, 0.4, 0, 0.309, 1.509, 0, 0, 5.091, 210, 3.018, 9.091, 158.101) },
  { ...baseCalc, id: 'r-calc-40t1', productId: 'p-gen40', family: 'SMC 40%-T1', lines: L(65, 35, 7, 1, 1, 0.4, 1.2, 0, 4, 4, 100, 2.3, 4, 149.933) },
  { ...baseCalc, id: 'r-calc-40o', productId: 'p-gen40', family: 'SMC 40%-O', lines: L(65, 35, 7, 1, 1, 0.4, 1.2, 0, 4, 4, 125, 2.2, 4, 166.533) },
  { ...baseCalc, id: 'r-calc-325', productId: 'p-gen40', family: 'SMC 32.5%', lines: L(75.676, 24.324, 12.432, 1.081, 1.081, 1.622, 1.189, 1.081, 5.405, 6.054, 183.784, 2.227, 2.703, 153.429) },
]

export const SEED_MACHINE: MachineProfile = {
  bladeMm: 2.5,
  viscosityCps: 10000,
  pasteHeightMm: 50,
  tex: 4800,
  cutInch: 1,
  cutters: [
    { on: true, rovings: 48, blades: 24 },
    { on: true, rovings: 48, blades: 24 },
  ],
}

export const SEED_SETTINGS: Settings = {
  companyName: 'SMC 기술·생산관리',
  companyLogo: '',
  ocrProvider: 'gemini',
  ocrApiKey: '',
  siteCode: 'HYVN',
  storageTempMaxC: 30,
  fillerTempMaxC: 45,
  mixRpmMax: 950,
  arealTolKg: 0.1,
  widthTolMm: 2,
  thicknessTolMm: 0.1,
  matureMinH: 18,
  matureMaxH: 36,
  shelfMonths: 2,
  cutterBladeChangeTon: 300,
  initViscMaxPs: 0,
  bladeBaseKg: 0,
}

export function buildBestWaterTankSeed() {
  const bestRecipe = SEED_RECIPES[0]
  const sg = pasteSG(bestRecipe.lines, SEED_MATERIALS)
  const gf = glassFraction(bestRecipe.lines, SEED_MATERIALS)
  const pastePhrSum = bestRecipe.lines
    .filter((l) => l.materialId !== 'm-glass')
    .reduce((s, l) => s + l.phr, 0) // 303.0
  const mgoPhr = bestRecipe.lines.find((l) => l.materialId === 'm-mgo')?.phr ?? 1.6
  const colorPhr = bestRecipe.lines.find((l) => l.materialId === 'm-color')?.phr ?? 3.4

  const setInput = {
    speed: 10,
    widthMm: 1100,
    arealKgM2: 4.6,
    gf,
    bladeMm: SEED_MACHINE.bladeMm,
    viscosityCps: SEED_MACHINE.viscosityCps,
    pasteHeightMm: SEED_MACHINE.pasteHeightMm,
    pasteSG: sg,
    tex: SEED_MACHINE.tex,
    cutInch: SEED_MACHINE.cutInch,
    cutters: SEED_MACHINE.cutters,
    mgoShare: mgoPhr / pastePhrSum,
    colorShare: colorPhr / pastePhrSum,
  }
  const setOut = computeSetting(setInput)!
  const todayStr = new Date().toISOString().slice(0, 10)

  const settingRun: SettingRun = {
    id: 's-tank-best',
    at: now,
    by: '기술연구소장',
    recipeId: bestRecipe.id,
    input: setInput,
    output: setOut,
    engine: ENGINE_VERSION,
  }

  const scaledPaste = scaleRecipe(bestRecipe.lines, SEED_MATERIALS, 350).filter(
    (l) => l.materialId !== 'm-glass',
  )
  const mixOrder: MixOrder = {
    id: 'mo-tank-best',
    no: `MX-${todayStr.slice(2).replace(/-/g, '')}-BEST`,
    date: todayStr,
    recipeId: bestRecipe.id,
    resinKg: 350,
    batches: 1,
    lines: scaledPaste.map((l) => ({
      materialId: l.materialId,
      planKg: Number(l.kg.toFixed(2)),
      actualKg: Number(l.kg.toFixed(2)),
      signedBy: '배합반장',
      signedAt: now,
    })),
    tempC: [26, 28, 31, 34, 38, 36],
    maxTempC: 38,
    maxRpm: 850,
    initViscPs: 380,
    initViscTempC: 32,
    worker: '배합반장',
    status: 'done',
    note: '★ 물탱크 BEST 황금배합 (1배치 컴파운드 1,515kg + 유리섬유 710kg = 총 2,225kg) 정밀 계량 완료',
  }

  const matLots: Record<string, string> = {}
  const actualUse: Record<string, number> = {}
  scaleRecipe(bestRecipe.lines, SEED_MATERIALS, 350).forEach((l) => {
    const m = SEED_MATERIALS.find((x) => x.id === l.materialId)
    matLots[l.materialId] = `LOT-${(m?.grade ?? l.materialId).replace(/[^A-Z0-9]/gi, '')}-2611`
    actualUse[l.materialId] = Number(l.kg.toFixed(1))
  })

  const boxGap = Number(setOut.boxGapMm.toFixed(2))
  const rpm = Number((setOut.cutterRpm[0] ?? 58.2).toFixed(1))

  const prodRun: ProductionRun = {
    id: 'run-tank-best',
    date: todayStr,
    productCode: 'SMCSHEETWTR33',
    lotNo: `HYVN-${todayStr.slice(2).replace(/-/g, '')}-01`,
    mixOrderId: mixOrder.id,
    settingRunId: settingRun.id,
    tempC: 24,
    humidity: 48,
    weather: '맑음',
    workers: 6,
    downtime: '비가동 없음 · BEST 황금배합 정상 가동',
    rolls: [1, 2, 3].map((no) => ({
      widthMm: 1100,
      speed: 10,
      db1: boxGap,
      db2: boxGap,
      cut1: rpm,
      cut2: rpm,
      arealKgM2: 4.6,
      thicknessMm: 3.0,
      impregPct: 99,
      grossKg: 755,
      netKg: 740,
      finalVisc: 450000,
      note: `${no}번 롤/크레이트 양호 (BEST 배합)`,
    })),
    matLots,
    actualUse,
    viscosity: [
      { label: '초기', ps: 380, tempC: 32 },
      { label: '5분', ps: 460, tempC: 33 },
      { label: '10분', ps: 550, tempC: 34 },
      { label: '15분', ps: 660, tempC: 35 },
      { label: '20분', ps: 780, tempC: 35 },
      { label: '25분', ps: 920, tempC: 36 },
    ],
    dischargeMeasured: {
      compound: Number(setOut.pumpA.toFixed(2)),
      mgo: Number(setOut.pumpMgO.toFixed(1)),
      color: Number(setOut.pumpColor.toFixed(1)),
    },
    glassLots: 'LOT-GF4800-2611',
    glassRollKg: 710,
    preShip: { edge: 'ok', tack: 'ok', impreg: 'ok', foreign: 'ok', pack: 'ok' },
    sampleGfPct: 31.9,
    targetArealKgM2: 4.6,
    targetWidthMm: 1100,
    targetThicknessMm: 3.0,
    notes: '물탱크 BEST 표준배합(황금처방) 적용 — 함침성 99%, 핀홀/기포 없음, 성형 점도 45만 cps 도달 확인.',
    status: 'open',
  }

  const sheetLot: SheetLot = {
    id: 'lot-tank-best-1',
    lotNo: prodRun.lotNo,
    runId: prodRun.id,
    productCode: 'SMCSHEETWTR33',
    producedAt: new Date(Date.now() - 28 * 3600_000).toISOString(),
    gfPct: 31.9,
    grossKg: 2265,
    netKg: 2220,
    released: false,
    note: '★ 물탱크 BEST 황금배합 숙성 완료 로트 (성형 최적 점도 450,000 cps)',
  }

  return { settingRun, mixOrder, prodRun, sheetLot }
}

export function seedDB(): DB {
  const best = buildBestWaterTankSeed()
  return {
    user: '기술연구소장',
    materials: SEED_MATERIALS,
    products: SEED_PRODUCTS,
    recipes: SEED_RECIPES,
    machine: SEED_MACHINE,
    settingRuns: [best.settingRun],
    mixOrders: [best.mixOrder],
    runs: [best.prodRun],
    lots: [best.sheetLot],
    settings: SEED_SETTINGS,
    audit: [],
  }
}
