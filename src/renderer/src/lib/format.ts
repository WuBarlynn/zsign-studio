export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = units[0]
  for (let i = 0; i < units.length; i += 1) {
    unit = units[i]
    if (value < 1024 || i === units.length - 1) break
    value /= 1024
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`
}

export function formatDate(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function parseExpiry(iso?: string): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

export function isExpired(iso?: string): boolean {
  const date = parseExpiry(iso)
  return Boolean(date && date.getTime() <= Date.now())
}

export function daysUntil(iso?: string): number | null {
  const date = parseExpiry(iso)
  if (!date) return null
  const diff = date.getTime() - Date.now()
  if (diff <= 0) return 0
  return Math.ceil(diff / 86_400_000)
}

export function expiryTone(iso?: string): 'ok' | 'warn' | 'danger' | 'unknown' {
  const date = parseExpiry(iso)
  if (!date) return 'unknown'
  if (date.getTime() <= Date.now()) return 'danger'
  const days = daysUntil(iso)
  if (days === null) return 'unknown'
  if (days <= 30) return 'warn'
  return 'ok'
}

export function expiryLabel(iso?: string): string {
  const date = parseExpiry(iso)
  if (!date) return '未知'
  const diff = Date.now() - date.getTime()
  if (diff >= 0) {
    const days = Math.ceil(diff / 86_400_000)
    return days <= 1 ? '刚刚到期' : `已过期 ${days} 天`
  }
  const days = Math.ceil(-diff / 86_400_000)
  if (days <= 60) return `${days} 天后到期`
  return formatDate(iso)
}

export function shortUdid(udid: string): string {
  if (udid.length <= 18) return udid
  return `${udid.slice(0, 8)}…${udid.slice(-8)}`
}

export function formatClock(timestamp?: number | null): string {
  if (!timestamp) return '—'
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes} 分 ${rest} 秒`
}

export function connectionLabel(connection: string): string {
  if (connection === 'USB') return 'USB'
  if (connection === 'Network') return 'Wi-Fi'
  return '未知'
}

export function deviceChannelLabel(device: {
  connection: string
  channels?: string[]
}): string {
  const channels = device.channels?.length ? device.channels : [device.connection]
  const usb = channels.includes('USB')
  const wifi = channels.includes('Network')
  if (usb && wifi) return 'USB + Wi-Fi'
  if (usb) return 'USB'
  if (wifi) return 'Wi-Fi'
  return '未知'
}

export function joinTeamId(teamId?: string): string {
  return teamId?.trim() || '—'
}
