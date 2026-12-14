import { describe, expect, it } from 'vitest'
import { isJobBusy } from './job-status'

describe('job status', () => {
  it('keeps the pipeline busy while canceling', () => {
    expect(isJobBusy('running')).toBe(true)
    expect(isJobBusy('canceling')).toBe(true)
    expect(isJobBusy('success')).toBe(false)
    expect(isJobBusy('failed')).toBe(false)
    expect(isJobBusy('canceled')).toBe(false)
    expect(isJobBusy(undefined)).toBe(false)
  })
})
