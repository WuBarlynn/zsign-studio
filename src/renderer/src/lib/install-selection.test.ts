import { describe, expect, it } from 'vitest'
import type { IpaInfo } from '@shared/types'
import {
  canBeginInstall,
  installSelectionPath,
  isCurrentInstallRequest,
  type InstallSelection
} from './install-selection'

const info: IpaInfo = {
  path: '/tmp/B.ipa',
  fileName: 'B.ipa',
  size: 1024,
  modifiedAt: 0,
  bundleId: 'com.example.b',
  name: 'B',
  version: '1.0',
  build: '1'
}

describe('install selection', () => {
  it('never exposes a path while loading or failed', () => {
    const loading: InstallSelection = {
      status: 'loading',
      requestId: 2,
      path: '/tmp/B.ipa'
    }
    const failed: InstallSelection = {
      status: 'failed',
      requestId: 3,
      path: '/tmp/B.ipa',
      error: '无法解析'
    }

    expect(installSelectionPath({ status: 'empty' })).toBeNull()
    expect(installSelectionPath(loading)).toBeNull()
    expect(installSelectionPath(failed)).toBeNull()
  })

  it('only exposes the successfully parsed file', () => {
    const ready: InstallSelection = { status: 'ready', requestId: 4, info }
    expect(installSelectionPath(ready)).toBe('/tmp/B.ipa')
  })

  it('rejects late results from an older request', () => {
    const ready: InstallSelection = { status: 'ready', requestId: 4, info }
    expect(isCurrentInstallRequest(ready, 4)).toBe(true)
    expect(isCurrentInstallRequest(ready, 3)).toBe(false)
    expect(isCurrentInstallRequest({ status: 'empty' }, 4)).toBe(false)
  })

  it('only allows submission for a ready selection with an online target', () => {
    const ready: InstallSelection = { status: 'ready', requestId: 4, info }
    const loading: InstallSelection = {
      status: 'loading',
      requestId: 5,
      path: '/tmp/C.ipa'
    }

    expect(canBeginInstall(ready, true, false)).toBe(true)
    expect(canBeginInstall(ready, false, false)).toBe(false)
    expect(canBeginInstall(ready, true, true)).toBe(false)
    expect(canBeginInstall(loading, true, false)).toBe(false)
  })
})
