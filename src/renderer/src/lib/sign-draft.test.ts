import { describe, expect, it } from 'vitest'
import {
  createSignDraft,
  hasPackageEdits,
  packageFields,
  withClearedPackageFields,
  withPackageFields
} from './sign-draft'

describe('sign draft isolation', () => {
  it('starts without package-level edits', () => {
    expect(hasPackageEdits(packageFields(createSignDraft()))).toBe(false)
  })

  it('clears package options but keeps identity, device and install intent when the IPA changes', () => {
    const draft = {
      ...createSignDraft(),
      ipaPath: '/tmp/A.ipa',
      mode: 'adhoc' as const,
      certId: 'cert-1',
      deviceUdid: 'device-1',
      installAfter: true,
      bundleId: 'com.example.a',
      bundleName: 'Renamed',
      bundleVersion: '2.0',
      zipLevel: 9,
      removeUisd: true,
      force: true,
      dylibs: ['/tmp/hook.dylib'],
      weakInject: true,
      injectExtensions: true
    }

    const next = withClearedPackageFields({ ...draft, ipaPath: '/tmp/B.ipa' })

    expect(next.ipaPath).toBe('/tmp/B.ipa')
    expect(next.mode).toBe('adhoc')
    expect(next.certId).toBe('cert-1')
    expect(next.deviceUdid).toBe('device-1')
    expect(next.installAfter).toBe(true)
    expect(next.bundleId).toBe('')
    expect(next.bundleName).toBe('')
    expect(next.bundleVersion).toBe('')
    expect(next.zipLevel).toBe(0)
    expect(next.removeUisd).toBe(false)
    expect(next.force).toBe(false)
    expect(next.dylibs).toEqual([])
    expect(next.weakInject).toBe(false)
    expect(next.injectExtensions).toBe(false)
  })

  it('reports edits only for options that differ from defaults', () => {
    const fields = packageFields({ ...createSignDraft(), bundleVersion: ' 2.0 ' })
    expect(hasPackageEdits(fields)).toBe(true)
    expect(hasPackageEdits({ ...fields, bundleVersion: '   ' })).toBe(false)
    expect(hasPackageEdits(packageFields({ ...createSignDraft(), dylibs: ['/tmp/a.dylib'] }))).toBe(true)
  })

  it('restores a stashed snapshot without mutating it', () => {
    const source = { ...createSignDraft(), bundleVersion: '2.0', removeWatch: true, dylibs: ['/tmp/a.dylib'] }
    const fields = packageFields(source)
    const target = withPackageFields({ ...createSignDraft(), ipaPath: '/tmp/B.ipa' }, fields)

    expect(target.bundleVersion).toBe('2.0')
    expect(target.removeWatch).toBe(true)
    expect(target.dylibs).toEqual(['/tmp/a.dylib'])
    expect(target.ipaPath).toBe('/tmp/B.ipa')

    target.dylibs.push('/tmp/b.dylib')
    expect(fields.dylibs).toEqual(['/tmp/a.dylib'])
  })
})
