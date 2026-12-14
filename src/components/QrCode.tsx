import { useMemo } from 'react'
import { encodeQr, qrSvgPath } from '../qrcode'

export default function QrCode({
  value,
  size = 96,
  title,
}: {
  value: string
  size?: number
  title?: string
}) {
  const { vb, path } = useMemo(() => {
    const qr = encodeQr(value || 'SMC')
    const quiet = 3
    return {
      vb: `${-quiet} ${-quiet} ${qr.size + quiet * 2} ${qr.size + quiet * 2}`,
      path: qrSvgPath(qr),
    }
  }, [value])

  return (
    <svg
      width={size}
      height={size}
      viewBox={vb}
      role="img"
      aria-label={title || 'QR Code'}
      shapeRendering="crispEdges"
      style={{ display: 'block', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 4 }}
    >
      {title && <title>{title}</title>}
      <rect x="-10" y="-10" width="200" height="200" fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  )
}
