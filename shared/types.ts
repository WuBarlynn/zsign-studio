export type DeviceConnection = 'USB' | 'Network' | 'unknown'

export interface IosDevice {
  udid: string
  name: string
  deviceClass: string
  productType: string
  productVersion: string
  buildVersion: string
  connection: DeviceConnection
  modelName: string
  icloudLocked?: boolean
  /** Every channel the same UDID was seen on; USB first. */
  channels: DeviceConnection[]
  /** usbmux, usbmux-simple or bonjour. */
  sources: string[]
  lastSeenAt: number
  /** Only the UDID is known, metadata is unavailable. */
  provisional: boolean
}

export interface IpaInfo {
  path: string
  fileName: string
  size: number
  modifiedAt: number
  bundleId: string
  name: string
  version: string
  build: string
  minOs?: string
  executable?: string
  appFolderName?: string
  iconDataUrl?: string
}

export interface ProfileInfo {
  name?: string
  uuid?: string
  teamId?: string
  teamName?: string
  expiresAt?: string
  createdAt?: string
  applicationIdentifier?: string
  getTaskAllow?: boolean
  provisionedDevices?: number
  provisionsAllDevices?: boolean
}

export interface CertAsset {
  id: string
  displayName: string
  commonName: string
  teamId?: string
  organization?: string
  notBefore?: string
  notAfter?: string
  serial?: string
  p12Path: string
  profilePath: string
  profile: ProfileInfo
  requiresPassword: boolean
  hasStoredPassword: boolean
  passwordStorage: PasswordStorage
  createdAt: string
  isActive: boolean
}

export type PairingRecordKind = 'classic' | 'remote'
export type PasswordStorage = 'keyring' | 'legacy' | 'none'

export interface PreflightRequest {
  ipaPath: string
  outputPath: string
  certId?: string
  adhoc: boolean
  bundleId?: string
  bundleName?: string
  bundleVersion?: string
  installAfterSign: boolean
  installDeviceUdid?: string
  installDeviceVersion?: string
  passwordProvided: boolean
  expectedInputSize?: number
  expectedInputModifiedMs?: number
}

export interface PreflightIssue {
  code: string
  scope: 'sign' | 'install'
  severity: 'block' | 'warning' | 'unknown'
  field?: string
  message: string
  action?: 'chooseCert' | 'chooseDevice' | 'changeOutput' | 'signOnly' | 'retry'
}

export interface PreflightResult {
  effective: {
    bundleId: string
    displayName: string
    version: string
    build: string
    outputPath: string
  }
  issues: PreflightIssue[]
  canSign: boolean
  canAttemptInstall: boolean
}

export interface PairingRecordFile {
  udid: string
  kind: PairingRecordKind
  remoteId?: string
  fileName: string
  path: string
  size: number
  modifiedAt: string
  source: 'local' | 'imported'
  backedUp: boolean
  hostId?: string
}

export interface PairingImportPreview {
  kind: PairingRecordKind
  key: string
  fileName: string
  existing: boolean
  identical: boolean
  suggestedBinding: boolean
}

export interface SignOptions {
  ipaPath: string
  outputPath: string
  certId?: string
  password?: string
  adhoc: boolean
  bundleId?: string
  bundleName?: string
  bundleVersion?: string
  zipLevel: number
  enableDocuments: boolean
  removeExtensions: boolean
  removeWatch: boolean
  removeUISupportedDevices: boolean
  force: boolean
  dylibs: string[]
  weakInject: boolean
  injectExtensions: boolean
  installAfterSign: boolean
  installDeviceUdid?: string
  installDeviceConnection?: DeviceConnection
  installDeviceVersion?: string
  keepTemp: boolean
  overwriteOutput: boolean
}

export interface SignResult {
  outputPath: string
  outputSize: number
  durationMs: number
  installed?: {
    ok: boolean
    transport: string
    error?: string
  }
}

export interface InstallAttemptInfo {
  label: string
  ok: boolean
  kind?: string
  summary?: string
  elapsedMs: number
}

export interface JobResult {
  outputPath?: string
  outputSize?: number
  durationMs?: number
  installed?: {
    ok: boolean
    transport: string
    error?: string
    kind?: string
    attempts?: InstallAttemptInfo[]
  }
  backup?: {
    ok: boolean
    fileName?: string
    error?: string
  }
  udid?: string
  transport?: string
  /** Source package of a standalone install. */
  ipaPath?: string
  /** WiFi readback result; false means the setting was not confirmed. */
  wifiConfirmed?: boolean
}

export type JobKind = 'sign' | 'install' | 'pair' | 'wifi'
export type JobStatus = 'running' | 'canceling' | 'success' | 'failed' | 'canceled'
export type JobStage = 'preparing' | 'signing' | 'packaging' | 'installing' | 'pairing' | 'done'

export interface JobLogLine {
  jobId: string
  line: string
  stream: 'stdout' | 'stderr' | 'system'
}

export interface JobState {
  jobId: string
  kind: JobKind
  status: JobStatus
  stage: JobStage
  startedAt: number
  finishedAt?: number
  error?: string
  transport?: string
  result?: JobResult
  seq: number
}

export interface JobEvent {
  type: 'log' | 'logs' | 'state'
  jobId: string
  seq?: number
  line?: JobLogLine
  lines?: JobLogLine[]
  state?: JobState
}

export interface StudioSettings {
  theme: 'dark' | 'light' | 'system'
  outputDir: string
  activeCertId?: string
  lastDeviceUdid?: string
  autoInstallAfterSign: boolean
  openOutputAfterSign: boolean
  zsignPath?: string
  backendPath?: string
}

export interface EnvCheckItem {
  key: 'zsign' | 'backend' | 'usbmux'
  label: string
  ok: boolean
  detail: string
  hint?: string
}

export interface EnvStatus {
  platform: NodeJS.Platform
  arch: string
  dataDir: string
  pairingHome: string
  items: EnvCheckItem[]
}

export interface InstallRequest {
  ipaPath: string
  udid: string
  connection: DeviceConnection
  productVersion?: string
}

export interface InstallOutcome {
  ok: boolean
  transport: string
  error?: string
}

export interface ImportCertRequest {
  p12Path: string
  profilePath: string
  password: string
  displayName?: string
}

export interface WindowState {
  maximized: boolean
  fullscreen: boolean
  platform: NodeJS.Platform
}

export interface AppMeta {
  version: string
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
}
