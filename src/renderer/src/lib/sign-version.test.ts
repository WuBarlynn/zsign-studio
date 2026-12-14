import { describe, expect, it } from 'vitest'
import { resolveVersionAndBuild } from './sign-version'

describe('version override', () => {
  it('writes the override to both version and build', () => {
    expect(resolveVersionAndBuild('2.0', '1.0', '54')).toEqual({
      version: '2.0',
      build: '2.0'
    })
  })

  it('keeps the original version and build when no override is entered', () => {
    expect(resolveVersionAndBuild('', '1.0', '54')).toEqual({
      version: '1.0',
      build: '54'
    })
    expect(resolveVersionAndBuild('   ', '1.0', '54')).toEqual({
      version: '1.0',
      build: '54'
    })
  })
})
