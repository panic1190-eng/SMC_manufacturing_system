import { describe, expect, it } from 'vitest'
import { buildLabelQrPayload, encodeQr, qrSvgPath } from './qrcode'

describe('QR Code encoder (ISO/IEC 18004 EC-M)', () => {
  it('encodes short LOT string into Version 1 (21x21) with valid finder patterns', () => {
    const qr = encodeQr('HYVN261214-01')
    expect(qr.size).toBe(21)
    // Top-left finder corners must be dark
    expect(qr.modules[0][0]).toBe(1)
    expect(qr.modules[0][6]).toBe(1)
    expect(qr.modules[6][0]).toBe(1)
    expect(qr.modules[3][3]).toBe(1)
    // Separator around top-left finder must be light
    expect(qr.modules[7][0]).toBe(0)
    expect(qr.modules[0][7]).toBe(0)
    // Dark module at (4*V + 9, 8) = (13, 8)
    expect(qr.modules[13][8]).toBe(1)
  })

  it('encodes standard SMC product label payload cleanly into SVG path', () => {
    const payload = buildLabelQrPayload({
      lotNo: 'HYVN261214-01',
      productCode: 'SMCSHEETWTR33',
      prodDate: '2026-12-14',
      expiryDate: '2027-02-14',
      gfPct: 31.9,
      grossKg: 2265,
      netKg: 2220,
      company: 'HYVINA',
    })
    const qr = encodeQr(payload)
    expect(qr.size).toBeGreaterThanOrEqual(29)
    expect(qr.size).toBeLessThanOrEqual(45)
    const d = qrSvgPath(qr)
    expect(d.startsWith('M')).toBe(true)
    expect(d.length).toBeGreaterThan(200)
  })

  it('places alignment patterns correctly on Version 7+ (45x45)', () => {
    const payload = 'A'.repeat(115) // Version 7 (122 bytes capacity)
    const qr = encodeQr(payload)
    expect(qr.size).toBe(45)
    // Center of alignment pattern at (6, 22) and (22, 6) must be dark, ring at distance 1 light
    expect(qr.modules[6][22]).toBe(1)
    expect(qr.modules[5][22]).toBe(0)
    expect(qr.modules[22][6]).toBe(1)
    expect(qr.modules[22][5]).toBe(0)
    // Dark module at (size - 8, 8) = (37, 8)
    expect(qr.modules[37][8]).toBe(1)
  })
})
