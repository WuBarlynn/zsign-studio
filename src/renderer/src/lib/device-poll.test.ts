import { describe, expect, it } from 'vitest'
import {
  DEVICE_POLL_ACTIVE,
  DEVICE_POLL_BURST,
  DEVICE_POLL_IDLE,
  DEVICE_POLL_MAX,
  DEVICE_POLL_PAIRING,
  DEVICE_POLL_SIGN_INSTALL,
  devicePollDelay
} from './device-poll'

const NOW = 1_700_000_000_000

describe('device polling', () => {
  it('polls fast on the device page and slowly on unrelated pages', () => {
    expect(devicePollDelay({ page: 'devices', installAfter: false, failures: 0, fastUntil: 0, now: NOW })).toBe(
      DEVICE_POLL_ACTIVE
    )
    expect(devicePollDelay({ page: 'pairing', installAfter: false, failures: 0, fastUntil: 0, now: NOW })).toBe(
      DEVICE_POLL_PAIRING
    )
    expect(devicePollDelay({ page: 'sign', installAfter: true, failures: 0, fastUntil: 0, now: NOW })).toBe(
      DEVICE_POLL_SIGN_INSTALL
    )
    expect(devicePollDelay({ page: 'sign', installAfter: false, failures: 0, fastUntil: 0, now: NOW })).toBe(
      DEVICE_POLL_IDLE
    )
    expect(devicePollDelay({ page: 'other', installAfter: true, failures: 0, fastUntil: 0, now: NOW })).toBe(
      DEVICE_POLL_IDLE
    )
  })

  it('backs off after failures up to a ceiling and recovers on success', () => {
    const failure = (failures: number): number =>
      devicePollDelay({ page: 'devices', installAfter: false, failures, fastUntil: 0, now: NOW })
    expect(failure(1)).toBe(DEVICE_POLL_ACTIVE * 2)
    expect(failure(2)).toBe(DEVICE_POLL_ACTIVE * 4)
    expect(failure(3)).toBe(DEVICE_POLL_ACTIVE * 8)
    expect(failure(10)).toBe(DEVICE_POLL_ACTIVE * 8)
    expect(failure(0)).toBe(DEVICE_POLL_ACTIVE)
    expect(
      devicePollDelay({ page: 'other', installAfter: false, failures: 2, fastUntil: 0, now: NOW })
    ).toBe(DEVICE_POLL_MAX)
  })

  it('uses a short burst window after a device disappears', () => {
    expect(
      devicePollDelay({
        page: 'sign',
        installAfter: false,
        failures: 0,
        fastUntil: NOW + 1000,
        now: NOW
      })
    ).toBe(DEVICE_POLL_BURST)
    expect(
      devicePollDelay({
        page: 'sign',
        installAfter: false,
        failures: 0,
        fastUntil: NOW,
        now: NOW
      })
    ).toBe(DEVICE_POLL_IDLE)
  })
})
