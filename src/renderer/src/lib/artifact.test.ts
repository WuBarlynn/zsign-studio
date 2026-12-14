import { describe, expect, it } from 'vitest'
import { retryArtifactDecision } from './artifact'

describe('retained sign artifact', () => {
  it('requires a connected device before retrying an install', () => {
    expect(retryArtifactDecision('00008030-AAAA', undefined)).toBe('blocked-no-device')
  })

  it('retries silently on the original target, regardless of UDID casing', () => {
    expect(retryArtifactDecision('00008030-AAAA', '00008030-aaaa')).toBe('ready')
  })

  it('asks for confirmation when the target device changed', () => {
    expect(retryArtifactDecision('00008030-AAAA', '00008110-BBBB')).toBe('confirm-target')
  })

  it('does not block artifacts signed without install-after-sign', () => {
    expect(retryArtifactDecision(undefined, '00008110-BBBB')).toBe('ready')
  })
})
