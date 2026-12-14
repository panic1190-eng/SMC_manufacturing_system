/**
 * ISO/IEC 18004 준수 순수 TypeScript QR 코드 생성기 (외부 라이브러리·인터넷 불필요)
 * - Error Correction Level M (15% 복원력 — 제조 현장 라벨 인쇄에 최적)
 * - Byte Mode (UTF-8 지원: 영문·숫자·한글)
 * - Versions 1 ~ 10 (최대 213바이트)
 */

interface VersionSpec {
  version: number
  totalCw: number
  ecPerBlock: number
  g1Blocks: number
  g1DataCw: number
  g2Blocks: number
  g2DataCw: number
  align: number[]
}

// ISO/IEC 18004 Table 7 & Table 9 (Error Correction Level M, Versions 1..10)
const SPECS_M: VersionSpec[] = [
  { version: 1, totalCw: 26, ecPerBlock: 10, g1Blocks: 1, g1DataCw: 16, g2Blocks: 0, g2DataCw: 0, align: [] },
  { version: 2, totalCw: 44, ecPerBlock: 16, g1Blocks: 1, g1DataCw: 28, g2Blocks: 0, g2DataCw: 0, align: [6, 18] },
  { version: 3, totalCw: 70, ecPerBlock: 26, g1Blocks: 1, g1DataCw: 44, g2Blocks: 0, g2DataCw: 0, align: [6, 22] },
  { version: 4, totalCw: 100, ecPerBlock: 18, g1Blocks: 2, g1DataCw: 32, g2Blocks: 0, g2DataCw: 0, align: [6, 26] },
  { version: 5, totalCw: 134, ecPerBlock: 24, g1Blocks: 2, g1DataCw: 43, g2Blocks: 0, g2DataCw: 0, align: [6, 30] },
  { version: 6, totalCw: 172, ecPerBlock: 16, g1Blocks: 4, g1DataCw: 27, g2Blocks: 0, g2DataCw: 0, align: [6, 34] },
  { version: 7, totalCw: 196, ecPerBlock: 18, g1Blocks: 4, g1DataCw: 31, g2Blocks: 0, g2DataCw: 0, align: [6, 22, 38] },
  { version: 8, totalCw: 242, ecPerBlock: 22, g1Blocks: 2, g1DataCw: 38, g2Blocks: 2, g2DataCw: 39, align: [6, 24, 42] },
  { version: 9, totalCw: 292, ecPerBlock: 22, g1Blocks: 3, g1DataCw: 36, g2Blocks: 2, g2DataCw: 37, align: [6, 26, 46] },
  { version: 10, totalCw: 346, ecPerBlock: 26, g1Blocks: 4, g1DataCw: 43, g2Blocks: 1, g2DataCw: 44, align: [6, 28, 50] },
]

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let v = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v
    GF_LOG[v] = i
    v <<= 1
    if (v & 0x100) v ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsCompute(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1]
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function formatBitsM(mask: number): number {
  // EC Level M = 00
  const d = mask & 0x7
  let rem = d << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10)
  }
  return ((d << 10) | rem) ^ 0x5412
}

function versionBits(v: number): number {
  let rem = v << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12)
  }
  return (v << 12) | rem
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCw = spec.g1Blocks * spec.g1DataCw + spec.g2Blocks * spec.g2DataCw
  const totalDataBits = totalDataCw * 8
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  // Byte Mode indicator (0100) + Character Count Indicator (8 bits for V1-9, 16 bits for V10+)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8)

  // Terminator (up to 4 zeros)
  const termLen = Math.min(4, totalDataBits - bits.length)
  for (let i = 0; i < termLen; i++) bits.push(0)

  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0)

  // Pack to bytes & fill with 0xEC / 0x11
  const dataBytes = new Uint8Array(totalDataCw)
  const curByteLen = bits.length / 8
  for (let i = 0; i < curByteLen; i++) {
    let b = 0
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]
    dataBytes[i] = b
  }
  const pads = [0xec, 0x11]
  for (let i = curByteLen; i < totalDataCw; i++) {
    dataBytes[i] = pads[(i - curByteLen) % 2]
  }

  // Split into RS blocks & compute EC codewords
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = dataBytes.slice(offset, offset + spec.g1DataCw)
    offset += spec.g1DataCw
    dataBlocks.push(blk)
    ecBlocks.push(rsCompute(blk, spec.ecPerBlock))
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = dataBytes.slice(offset, offset + spec.g2DataCw)
    offset += spec.g2DataCw
    dataBlocks.push(blk)
    ecBlocks.push(rsCompute(blk, spec.ecPerBlock))
  }

  // Interleave data codewords, then EC codewords
  const out = new Uint8Array(spec.totalCw)
  let pos = 0
  const maxDataLen = Math.max(spec.g1DataCw, spec.g2DataCw)
  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b].length) out[pos++] = dataBlocks[b][col]
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      out[pos++] = ecBlocks[b][col]
    }
  }
  return out
}

function penaltyScore(grid: Uint8Array[], size: number): number {
  let score = 0
  // Rule 1: 5+ consecutive same-color modules in row or col
  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        run++
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else {
        run = 1
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        run++
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else {
        run = 1
      }
    }
  }
  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c]
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        score += 3
      }
    }
  }
  // Rule 3: finder-like 1:1:3:1:1 patterns (with 4 white on either side)
  const patA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
  const patB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      let okA = true
      let okB = true
      for (let k = 0; k < 11; k++) {
        if (grid[r][c + k] !== patA[k]) okA = false
        if (grid[r][c + k] !== patB[k]) okB = false
      }
      if (okA || okB) score += 40
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      let okA = true
      let okB = true
      for (let k = 0; k < 11; k++) {
        if (grid[r + k][c] !== patA[k]) okA = false
        if (grid[r + k][c] !== patB[k]) okB = false
      }
      if (okA || okB) score += 40
    }
  }
  // Rule 4: dark module ratio balance
  let dark = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += grid[r][c]
  }
  const pct = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(pct - 50) / 5) * 10
  return score
}

export interface QrMatrix {
  size: number
  modules: Uint8Array[]
}

/** 문자열을 QR 매트릭스(0/1 2차원 배열)로 인코딩 */
export function encodeQr(text: string): QrMatrix {
  let bytes = encodeUtf8(text)
  let spec = SPECS_M.find((s) => {
    const capCw = s.g1Blocks * s.g1DataCw + s.g2Blocks * s.g2DataCw
    const headerBits = 4 + (s.version <= 9 ? 8 : 16)
    return bytes.length * 8 + headerBits <= capCw * 8
  })
  // 213바이트 초과 시 안전하게 최대 용량으로 절단
  if (!spec) {
    spec = SPECS_M[SPECS_M.length - 1]
    bytes = bytes.slice(0, 213)
  }

  const size = 17 + 4 * spec.version
  const isFunc: Uint8Array[] = Array.from({ length: size }, () => new Uint8Array(size))
  const base: Uint8Array[] = Array.from({ length: size }, () => new Uint8Array(size))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    isFunc[r][c] = 1
    base[r][c] = dark ? 1 : 0
  }

  // 1) 3 Finder Patterns + Separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFunc(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // 2) Timing Patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // 3) Alignment Patterns (3개 파인더 영역만 제외 — 타이밍 패턴 위는 정상 배치)
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      const inFinder =
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8)
      if (inFinder) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(ar + dr, ac + dc, dark)
        }
      }
    }
  }

  // 4) Reserve Format Information areas & Dark Module
  const writeFormat = (grid: Uint8Array[], markFunc: boolean, mask: number) => {
    const bits = formatBitsM(mask)
    const bitAt = (k: number) => ((bits >>> k) & 1) === 1
    const put = (r: number, c: number, dark: boolean) => {
      if (markFunc) isFunc[r][c] = 1
      grid[r][c] = dark ? 1 : 0
    }
    // Copy 1 (top-left)
    put(8, 0, bitAt(14))
    put(8, 1, bitAt(13))
    put(8, 2, bitAt(12))
    put(8, 3, bitAt(11))
    put(8, 4, bitAt(10))
    put(8, 5, bitAt(9))
    put(8, 7, bitAt(8))
    put(8, 8, bitAt(7))
    put(7, 8, bitAt(6))
    put(5, 8, bitAt(5))
    put(4, 8, bitAt(4))
    put(3, 8, bitAt(3))
    put(2, 8, bitAt(2))
    put(1, 8, bitAt(1))
    put(0, 8, bitAt(0))
    // Copy 2 (bottom-left + top-right)
    for (let i = 0; i < 7; i++) {
      put(size - 1 - i, 8, bitAt(14 - i))
    }
    put(size - 8, 8, true) // Dark module (4*V + 9, 8)
    for (let i = 0; i < 8; i++) {
      put(8, size - 8 + i, bitAt(7 - i))
    }
  }
  writeFormat(base, true, 0)

  // 5) Version Information (V >= 7)
  if (spec.version >= 7) {
    const vb = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vb >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(b, a, dark)
      setFunc(a, b, dark)
    }
  }

  // 6) Place Data + EC Codewords in zigzag order
  const codewords = buildCodewords(bytes, spec)
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunc[r][c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx++
        }
        base[r][c] = dark ? 1 : 0
      }
    }
    upward = !upward
  }

  // 7) Evaluate all 8 masks & pick lowest penalty
  let bestGrid = base
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const cand = base.map((row) => row.slice())
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskCond(mask, r, c)) {
          cand[r][c] ^= 1
        }
      }
    }
    writeFormat(cand, false, mask)
    const sc = penaltyScore(cand, size)
    if (sc < bestScore) {
      bestScore = sc
      bestGrid = cand
    }
  }

  return { size, modules: bestGrid }
}

/** QR 매트릭스를 단일 SVG path 문자열로 변환 (고해상도 인쇄 최적화) */
export function qrSvgPath(qr: QrMatrix): string {
  const parts: string[] = []
  for (let r = 0; r < qr.size; r++) {
    const row = qr.modules[r]
    for (let c = 0; c < qr.size; c++) {
      if (row[c]) parts.push(`M${c},${r}h1v1h-1z`)
    }
  }
  return parts.join('')
}

/** SMC 완제품 라벨용 표준 QR 페이로드 문자열 생성 */
export function buildLabelQrPayload(info: {
  lotNo: string
  productCode: string
  prodDate: string
  expiryDate: string
  gfPct?: string | number
  grossKg?: string | number
  netKg?: string | number
  company?: string
}): string {
  const lines = [
    `LOT:${info.lotNo}`,
    `PROD:${info.productCode}`,
    `MFG:${info.prodDate}`,
    `EXP:${info.expiryDate}`,
  ]
  if (info.gfPct !== undefined && info.gfPct !== '') lines.push(`GF:${info.gfPct}%`)
  if (info.grossKg !== undefined && info.grossKg !== '') lines.push(`GROSS:${info.grossKg}kg`)
  if (info.netKg !== undefined && info.netKg !== '') lines.push(`NET:${info.netKg}kg`)
  if (info.company) lines.push(`CO:${info.company}`)
  return lines.join('\n')
}
