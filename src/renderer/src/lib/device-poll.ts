export type DevicePollPage = 'devices' | 'pairing' | 'sign' | 'other'

export const DEVICE_POLL_ACTIVE = 3000
export const DEVICE_POLL_PAIRING = 6000
export const DEVICE_POLL_SIGN_INSTALL = 4500
export const DEVICE_POLL_IDLE = 12000
export const DEVICE_POLL_BURST = 1500
export const DEVICE_POLL_MAX = 30000
export const DEVICE_BURST_WINDOW = 15000

export function baseDevicePollDelay(page: DevicePollPage, installAfter: boolean): number {
  if (page === 'devices') return DEVICE_POLL_ACTIVE
  if (page === 'pairing') return DEVICE_POLL_PAIRING
  if (page === 'sign' && installAfter) return DEVICE_POLL_SIGN_INSTALL
  return DEVICE_POLL_IDLE
}

/**
 * Polling backs off while scans keep failing, but a device that just vanished
 * keeps a short fast window so it reappears on the other channel quickly.
 */
export function devicePollDelay(state: {
  page: DevicePollPage
  installAfter: boolean
  failures: number
  fastUntil: number
  now: number
}): number {
  if (state.fastUntil > state.now) return DEVICE_POLL_BURST
  const base = baseDevicePollDelay(state.page, state.installAfter)
  if (state.failures <= 0) return base
  return Math.min(base * 2 ** Math.min(state.failures, 3), DEVICE_POLL_MAX)
}
