export type SignMode = 'cert' | 'adhoc'

/** Options that belong to the loaded IPA and must not leak into another package. */
export interface PackageFields {
  bundleId: string
  bundleName: string
  bundleVersion: string
  zipLevel: number
  enableDocuments: boolean
  removeExtensions: boolean
  removeWatch: boolean
  removeUisd: boolean
  force: boolean
  dylibs: string[]
  weakInject: boolean
  injectExtensions: boolean
}

/** Editing draft shared by the whole shell so navigating between pages keeps it. */
export interface SignDraft extends PackageFields {
  ipaPath: string | null
  mode: SignMode
  certId: string
  installAfter: boolean
  deviceUdid: string
}

export function createSignDraft(): SignDraft {
  return {
    ipaPath: null,
    mode: 'cert',
    certId: '',
    bundleId: '',
    bundleName: '',
    bundleVersion: '',
    zipLevel: 0,
    enableDocuments: false,
    removeExtensions: false,
    removeWatch: false,
    removeUisd: false,
    force: false,
    dylibs: [],
    weakInject: false,
    injectExtensions: false,
    installAfter: false,
    deviceUdid: ''
  }
}

export function packageFields(draft: SignDraft): PackageFields {
  return {
    bundleId: draft.bundleId,
    bundleName: draft.bundleName,
    bundleVersion: draft.bundleVersion,
    zipLevel: draft.zipLevel,
    enableDocuments: draft.enableDocuments,
    removeExtensions: draft.removeExtensions,
    removeWatch: draft.removeWatch,
    removeUisd: draft.removeUisd,
    force: draft.force,
    dylibs: [...draft.dylibs],
    weakInject: draft.weakInject,
    injectExtensions: draft.injectExtensions
  }
}

export function hasPackageEdits(fields: PackageFields): boolean {
  return (
    fields.bundleId.trim().length > 0 ||
    fields.bundleName.trim().length > 0 ||
    fields.bundleVersion.trim().length > 0 ||
    fields.zipLevel !== 0 ||
    fields.enableDocuments ||
    fields.removeExtensions ||
    fields.removeWatch ||
    fields.removeUisd ||
    fields.force ||
    fields.dylibs.length > 0 ||
    fields.weakInject ||
    fields.injectExtensions
  )
}

/** Keeps identity, device and install intent, drops every option tied to the previous package. */
export function withClearedPackageFields(draft: SignDraft): SignDraft {
  return {
    ...draft,
    bundleId: '',
    bundleName: '',
    bundleVersion: '',
    zipLevel: 0,
    enableDocuments: false,
    removeExtensions: false,
    removeWatch: false,
    removeUisd: false,
    force: false,
    dylibs: [],
    weakInject: false,
    injectExtensions: false
  }
}

export function withPackageFields(draft: SignDraft, fields: PackageFields): SignDraft {
  return { ...draft, ...fields, dylibs: [...fields.dylibs] }
}
