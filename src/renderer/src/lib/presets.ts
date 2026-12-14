import type { SignDraft, SignMode } from './sign-draft'

/**
 * A reusable signing configuration. It never carries passwords, source/output
 * paths, the device target or the install-after-sign intent.
 */
export interface SignPreset {
  id: string
  name: string
  /** Original bundle id of the package the preset was captured from. */
  appBundleId?: string
  mode: SignMode
  certId: string
  bundleId: string
  bundleName: string
  bundleVersion: string
  zipLevel: number
  enableDocuments: boolean
  removeExtensions: boolean
  removeWatch: boolean
  removeUisd: boolean
  force: boolean
  weakInject: boolean
  injectExtensions: boolean
}

export interface PresetDiffEntry {
  label: string
  current: string
  preset: string
}

export interface PresetDiff {
  changes: PresetDiffEntry[]
  /** The preset points at a certificate that no longer exists. */
  missingCert: boolean
  /** The preset was saved for another app than the loaded package. */
  appMismatch: boolean
  presetAppBundleId?: string
  currentAppBundleId?: string
}

export const PRESET_STORAGE_KEY = 'zsign-studio.presets.v1'
const MAX_PRESETS = 20

function yesNo(value: boolean): string {
  return value ? '开启' : '关闭'
}

function text(value: string): string {
  return value.trim() ? value.trim() : '原值'
}

export function presetFromDraft(
  draft: SignDraft,
  options: { id: string; name: string; appBundleId?: string }
): SignPreset {
  return {
    id: options.id,
    name: options.name.trim(),
    appBundleId: options.appBundleId?.trim() || undefined,
    mode: draft.mode,
    certId: draft.mode === 'cert' ? draft.certId : '',
    bundleId: draft.bundleId.trim(),
    bundleName: draft.bundleName.trim(),
    bundleVersion: draft.bundleVersion.trim(),
    zipLevel: draft.zipLevel,
    enableDocuments: draft.enableDocuments,
    removeExtensions: draft.removeExtensions,
    removeWatch: draft.removeWatch,
    removeUisd: draft.removeUisd,
    force: draft.force,
    weakInject: draft.weakInject,
    injectExtensions: draft.injectExtensions
  }
}

/** Applies a preset without touching package-specific or installation state. */
export function applyPreset(draft: SignDraft, preset: SignPreset): SignDraft {
  return {
    ...draft,
    mode: preset.mode,
    certId: preset.mode === 'cert' ? preset.certId : '',
    bundleId: preset.bundleId,
    bundleName: preset.bundleName,
    bundleVersion: preset.bundleVersion,
    zipLevel: preset.zipLevel,
    enableDocuments: preset.enableDocuments,
    removeExtensions: preset.removeExtensions,
    removeWatch: preset.removeWatch,
    removeUisd: preset.removeUisd,
    force: preset.force,
    weakInject: preset.weakInject,
    injectExtensions: preset.injectExtensions
  }
}

export function presetDiff(
  preset: SignPreset,
  draft: SignDraft,
  context: {
    currentAppBundleId?: string
    certIds: string[]
    certLabel?: (id: string) => string
  }
): PresetDiff {
  const changes: PresetDiffEntry[] = []
  const certLabel = context.certLabel ?? ((id: string) => (id ? id : '未选择'))

  if (preset.mode !== draft.mode) {
    changes.push({ label: '签名模式', current: draft.mode === 'cert' ? '证书' : 'Ad-hoc', preset: preset.mode === 'cert' ? '证书' : 'Ad-hoc' })
  }
  if (preset.mode === 'cert' && preset.certId !== draft.certId) {
    changes.push({ label: '证书', current: certLabel(draft.certId), preset: certLabel(preset.certId) })
  }

  const packageChanges: Array<[string, string, string]> = [
    ['Bundle ID', text(draft.bundleId), text(preset.bundleId)],
    ['显示名称', text(draft.bundleName), text(preset.bundleName)],
    ['版本', text(draft.bundleVersion), text(preset.bundleVersion)],
    ['压缩等级', draft.zipLevel ? String(draft.zipLevel) : '默认', preset.zipLevel ? String(preset.zipLevel) : '默认'],
    ['启用文档', yesNo(draft.enableDocuments), yesNo(preset.enableDocuments)],
    ['移除扩展', yesNo(draft.removeExtensions), yesNo(preset.removeExtensions)],
    ['移除 Watch', yesNo(draft.removeWatch), yesNo(preset.removeWatch)],
    ['移除设备列表', yesNo(draft.removeUisd), yesNo(preset.removeUisd)],
    ['强制签名', yesNo(draft.force), yesNo(preset.force)],
    ['弱引用注入', yesNo(draft.weakInject), yesNo(preset.weakInject)],
    ['注入扩展', yesNo(draft.injectExtensions), yesNo(preset.injectExtensions)]
  ]
  for (const [label, current, presetValue] of packageChanges) {
    if (current !== presetValue) changes.push({ label, current, preset: presetValue })
  }

  const missingCert =
    preset.mode === 'cert' && Boolean(preset.certId) && !context.certIds.includes(preset.certId)
  const appMismatch = Boolean(
    preset.appBundleId &&
      context.currentAppBundleId &&
      preset.appBundleId !== context.currentAppBundleId
  )
  return {
    changes,
    missingCert,
    appMismatch,
    presetAppBundleId: preset.appBundleId,
    currentAppBundleId: context.currentAppBundleId
  }
}

function isPreset(value: unknown): value is SignPreset {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    (item.mode === 'cert' || item.mode === 'adhoc') &&
    typeof item.certId === 'string' &&
    typeof item.bundleId === 'string' &&
    typeof item.bundleName === 'string' &&
    typeof item.bundleVersion === 'string' &&
    typeof item.zipLevel === 'number' &&
    typeof item.enableDocuments === 'boolean' &&
    typeof item.removeExtensions === 'boolean' &&
    typeof item.removeWatch === 'boolean' &&
    typeof item.removeUisd === 'boolean' &&
    typeof item.force === 'boolean' &&
    typeof item.weakInject === 'boolean' &&
    typeof item.injectExtensions === 'boolean'
  )
}

/** Malformed or hand-edited storage must never break the signing page. */
export function parsePresets(raw: string | null): SignPreset[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isPreset).slice(0, MAX_PRESETS)
  } catch {
    return []
  }
}

export function serializePresets(presets: SignPreset[]): string {
  return JSON.stringify(presets.slice(0, MAX_PRESETS))
}

/** Saves under a unique name so two presets cannot shadow each other. */
export function upsertPreset(presets: SignPreset[], preset: SignPreset): SignPreset[] {
  const others = presets.filter((item) => item.id !== preset.id && item.name !== preset.name)
  return [preset, ...others].slice(0, MAX_PRESETS)
}
