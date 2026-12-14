import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyDroppedPaths,
  deliverDroppedPaths,
  pushDropConsumer,
  resetDropConsumers
} from './drop-router'

afterEach(() => {
  resetDropConsumers()
})

describe('classifyDroppedPaths', () => {
  it('groups supported materials and keeps unknown files', () => {
    const groups = classifyDroppedPaths([
      '/tmp/App.IPA',
      '/tmp/cert.p12',
      '/tmp/key.PFX',
      '/tmp/profile.mobileprovision',
      '/tmp/pair.plist',
      '/tmp/readme.txt'
    ])

    expect(groups.ipa).toEqual(['/tmp/App.IPA'])
    expect(groups.cert).toEqual(['/tmp/cert.p12', '/tmp/key.PFX'])
    expect(groups.profile).toEqual(['/tmp/profile.mobileprovision'])
    expect(groups.pairing).toEqual(['/tmp/pair.plist'])
    expect(groups.unknown).toEqual(['/tmp/readme.txt'])
  })
})

describe('drop routing', () => {
  it('lets the most recently registered consumer handle the drop first', () => {
    const calls: string[] = []
    pushDropConsumer({ id: 'page', handle: () => (calls.push('page'), true) })
    const removeOverlay = pushDropConsumer({
      id: 'overlay',
      handle: () => (calls.push('overlay'), true)
    })

    expect(deliverDroppedPaths(['/tmp/App.ipa'])).toBe(true)
    expect(calls).toEqual(['overlay'])

    removeOverlay()
    expect(deliverDroppedPaths(['/tmp/App.ipa'])).toBe(true)
    expect(calls).toEqual(['overlay', 'page'])
  })

  it('falls through when no consumer takes the drop', () => {
    pushDropConsumer({ id: 'overlay', handle: () => false })
    expect(deliverDroppedPaths(['/tmp/App.ipa'])).toBe(false)
  })

  it('ignores a consumer that throws and keeps routing', () => {
    const fallback = vi.fn(() => true)
    pushDropConsumer({
      id: 'broken',
      handle: () => {
        throw new Error('boom')
      }
    })
    pushDropConsumer({ id: 'page', handle: fallback })

    expect(deliverDroppedPaths(['/tmp/App.ipa'])).toBe(true)
    expect(fallback).toHaveBeenCalledTimes(1)
  })
})
