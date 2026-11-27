import React from 'react'
import { Glasses, Monitor, Smartphone, Tablet, Tv, Watch } from 'lucide-react'

export function DeviceGlyph({
  deviceClass,
  size = 22,
  className = ''
}: {
  deviceClass: string
  size?: number
  className?: string
}): React.JSX.Element {
  const cls = `device-glyph ${className}`.trim()
  switch (deviceClass) {
    case 'iPad':
      return (
        <span className={cls}>
          <Tablet size={size} />
        </span>
      )
    case 'Watch':
      return (
        <span className={cls}>
          <Watch size={size} />
        </span>
      )
    case 'AppleTV':
      return (
        <span className={cls}>
          <Tv size={size} />
        </span>
      )
    case 'RealityDevice':
      return (
        <span className={cls}>
          <Glasses size={size} />
        </span>
      )
    case 'Mac':
      return (
        <span className={cls}>
          <Monitor size={size} />
        </span>
      )
    default:
      return (
        <span className={cls}>
          <Smartphone size={size} />
        </span>
      )
  }
}
