import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  daysUntil,
  deviceChannelLabel,
  expiryLabel,
  expiryTone,
  formatClock,
  isExpired
} from './format'

const NOW = new Date('2026-12-14T12:00:00+08:00').getTime()

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString()
}

describe('certificate expiry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('treats a just-expired timestamp as expired, not as today', () => {
    const oneSecondAgo = iso(-1_000)
    expect(isExpired(oneSecondAgo)).toBe(true)
    expect(expiryTone(oneSecondAgo)).toBe('danger')
    expect(expiryLabel(oneSecondAgo)).toBe('刚刚到期')
    expect(daysUntil(oneSecondAgo)).toBe(0)
  })

  it('does not round an expired hour up to today', () => {
    const oneHourAgo = iso(-60 * 60 * 1_000)
    expect(expiryTone(oneHourAgo)).toBe('danger')
    expect(expiryLabel(oneHourAgo)).toBe('刚刚到期')
  })

  it('reports expired days after the first day', () => {
    const twoDaysAgo = iso(-2 * 86_400_000)
    expect(expiryTone(twoDaysAgo)).toBe('danger')
    expect(expiryLabel(twoDaysAgo)).toBe('已过期 2 天')
  })

  it('keeps future timestamps in the future', () => {
    const oneHourAhead = iso(60 * 60 * 1_000)
    expect(isExpired(oneHourAhead)).toBe(false)
    expect(expiryTone(oneHourAhead)).toBe('warn')
    expect(daysUntil(oneHourAhead)).toBe(1)
    expect(expiryLabel(oneHourAhead)).toBe('1 天后到期')
  })

  it('returns unknown for missing or invalid dates', () => {
    expect(daysUntil(undefined)).toBeNull()
    expect(daysUntil('not-a-date')).toBeNull()
    expect(expiryTone('not-a-date')).toBe('unknown')
    expect(expiryLabel('not-a-date')).toBe('未知')
    expect(isExpired('not-a-date')).toBe(false)
  })
})

describe('device labels', () => {
  it('shows every channel for one physical device', () => {
    expect(deviceChannelLabel({ connection: 'USB', channels: ['USB', 'Network'] })).toBe(
      'USB + Wi-Fi'
    )
    expect(deviceChannelLabel({ connection: 'USB', channels: ['USB'] })).toBe('USB')
    expect(deviceChannelLabel({ connection: 'Network' })).toBe('Wi-Fi')
    expect(deviceChannelLabel({ connection: 'unknown', channels: [] })).toBe('未知')
  })

  it('formats the last scan time and rejects missing values', () => {
    expect(formatClock(undefined)).toBe('—')
    expect(formatClock(0)).toBe('—')
    expect(formatClock(NOW)).toMatch(/\d{1,2}:\d{2}:\d{2}/)
  })
})
