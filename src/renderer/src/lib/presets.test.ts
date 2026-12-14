import { describe, expect, it } from 'vitest'
import { createSignDraft } from './sign-draft'
import {
  applyPreset,
  parsePresets,
  presetDiff,
  presetFromDraft,
  serializePresets,
  upsertPreset,
  PRESET_STORAGE_KEY,
  type SignPreset
} from './presets'

function draftWith(overrides: Partial<ReturnType<typeof createSignDraft>>) {
  return { ...createSignDraft(), ...overrides }
}

describe('signing presets', () => {
  it('never stores passwords, paths, devices or install intent', () => {
    const preset = presetFromDraft(
      draftWith({
        mode: 'cert',
        certId: 'cert-1',
        bundleId: 'com.example.override',
        installAfter: true,
        deviceUdid: 'FAKE-UDID-1',
        dylibs: ['/tmp/a.dylib'],
        ipaPath: '/tmp/source.ipa'
      }),
      { id: 'preset-1', name: ' 常用配置 ', appBundleId: 'com.example.fixture' }
    )
    expect(preset.name).toBe('常用配置')
    expect(preset.appBundleId).toBe('com.example.fixture')
    expect(preset.certId).toBe('cert-1')
    const keys = Object.keys(preset)
    for (const forbidden of ['password', 'ipaPath', 'outputPath', 'installAfter', 'deviceUdid', 'dylibs']) {
      expect(keys).not.toContain(forbidden)
    }
    expect(PRESET_STORAGE_KEY).toMatch(/presets/)
  })

  it('keeps the loaded package, device and dylibs when applied', () => {
    const draft = draftWith({
      ipaPath: '/tmp/b.ipa',
      deviceUdid: 'UDID-B',
      installAfter: true,
      dylibs: ['/tmp/inject.dylib'],
      zipLevel: 0
    })
    const preset: SignPreset = {
      id: 'p1',
      name: '压缩',
      appBundleId: 'com.example.other',
      mode: 'adhoc',
      certId: '',
      bundleId: 'com.example.new',
      bundleName: '新名称',
      bundleVersion: '2.0',
      zipLevel: 9,
      enableDocuments: true,
      removeExtensions: true,
      removeWatch: false,
      removeUisd: false,
      force: true,
      weakInject: false,
      injectExtensions: false
    }
    const next = applyPreset(draft, preset)
    expect(next.ipaPath).toBe('/tmp/b.ipa')
    expect(next.deviceUdid).toBe('UDID-B')
    expect(next.installAfter).toBe(true)
    expect(next.dylibs).toEqual(['/tmp/inject.dylib'])
    expect(next.mode).toBe('adhoc')
    expect(next.certId).toBe('')
    expect(next.zipLevel).toBe(9)
    expect(next.bundleName).toBe('新名称')
    expect(next.force).toBe(true)
  })

  it('reports app mismatch, missing certificate and changed fields', () => {
    const preset: SignPreset = {
      id: 'p1',
      name: '预设',
      appBundleId: 'com.example.fixture',
      mode: 'cert',
      certId: 'deleted-cert',
      bundleId: '',
      bundleName: '',
      bundleVersion: '',
      zipLevel: 0,
      enableDocuments: false,
      removeExtensions: false,
      removeWatch: false,
      removeUisd: false,
      force: false,
      weakInject: false,
      injectExtensions: false
    }
    const diff = presetDiff(preset, draftWith({ certId: 'cert-live', force: true }), {
      currentAppBundleId: 'com.example.another',
      certIds: ['cert-live'],
      certLabel: (id) => (id === 'cert-live' ? '有效证书' : '已删除证书')
    })
    expect(diff.appMismatch).toBe(true)
    expect(diff.presetAppBundleId).toBe('com.example.fixture')
    expect(diff.currentAppBundleId).toBe('com.example.another')
    expect(diff.missingCert).toBe(true)
    expect(diff.changes).toContainEqual({ label: '证书', current: '有效证书', preset: '已删除证书' })
    expect(diff.changes).toContainEqual({ label: '强制签名', current: '开启', preset: '关闭' })
  })

  it('accepts ad-hoc presets without a certificate', () => {
    const preset = presetFromDraft(draftWith({ mode: 'adhoc', certId: 'ignored' }), {
      id: 'p2',
      name: 'Ad-hoc'
    })
    expect(preset.certId).toBe('')
    const diff = presetDiff(preset, draftWith({ mode: 'adhoc' }), { certIds: [] })
    expect(diff.missingCert).toBe(false)
    expect(diff.changes).toEqual([])
  })

  it('ignores malformed stored presets and replaces duplicate names', () => {
    expect(parsePresets('not json')).toEqual([])
    expect(parsePresets(JSON.stringify([{ id: 1 }]))).toEqual([])
    const valid = presetFromDraft(createSignDraft(), { id: 'a', name: 'A' })
    expect(parsePresets(serializePresets([valid]))).toHaveLength(1)

    const renamed: SignPreset = { ...valid, id: 'b', name: 'A' }
    const merged = upsertPreset([valid], renamed)
    expect(merged).toHaveLength(1)
    expect(merged[0].id).toBe('b')
  })
})
