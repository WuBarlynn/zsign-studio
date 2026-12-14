import type {
  AppMeta,
  CertAsset,
  DeviceConnection,
  EnvStatus,
  ImportCertRequest,
  InstallRequest,
  IosDevice,
  IpaInfo,
  JobEvent,
  JobLogLine,
  JobState,
  PairingImportPreview,
  PairingRecordFile,
  PairingRecordKind,
  PreflightRequest,
  PreflightResult,
  SignOptions,
  StudioSettings,
  WindowState
} from './types'

export interface PickCertFilesResult {
  p12Path: string
  profilePath: string
}

export interface PickFileOptions {
  title?: string
  extensions?: string[]
}

export interface DeviceListResult {
  devices: IosDevice[]
  error?: string | null
  /** usbmux answered; an empty list means no device is connected. */
  channelOk?: boolean
  /** The scan also probed Bonjour for network devices. */
  bonjourProbed?: boolean
  scannedAt?: number
}

export interface StudioApi {
  app: {
    meta(): Promise<AppMeta>
    windowState(): Promise<WindowState>
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    onWindowState(callback: (state: WindowState) => void): () => void
    onOpenFile(callback: (filePath: string) => void): () => void
    /** Drains paths opened before the renderer was ready. */
    takeLaunchPaths(): Promise<string[]>
  }
  settings: {
    get(): Promise<StudioSettings>
    update(patch: Partial<StudioSettings>): Promise<StudioSettings>
  }
  env: {
    check(): Promise<EnvStatus>
  }
  diagnostics: {
    export(text: string): Promise<string | null>
  }
  ipa: {
    pick(): Promise<string | null>
    inspect(path: string): Promise<IpaInfo>
    suggestOutput(ipaPath: string, appName?: string): Promise<string>
    reveal(path: string): Promise<void>
  }
  certs: {
    list(): Promise<CertAsset[]>
    pickFiles(): Promise<PickCertFilesResult | null>
    import(request: ImportCertRequest): Promise<CertAsset>
    delete(id: string): Promise<void>
    setActive(id: string): Promise<void>
    rename(id: string, name: string): Promise<CertAsset>
    forgetPassword(id: string): Promise<void>
    reveal(id: string): Promise<void>
  }
  pairing: {
    list(): Promise<PairingRecordFile[]>
    pickFile(): Promise<string | null>
    previewImport(path: string, udid?: string): Promise<PairingImportPreview>
    importFile(path: string, udid?: string, overwrite?: boolean): Promise<PairingRecordFile>
    exportRecord(udid: string, kind?: PairingRecordKind): Promise<string | null>
    remove(udid: string, kind?: PairingRecordKind): Promise<void>
    backup(udid: string, kind?: PairingRecordKind): Promise<PairingRecordFile>
    openFolder(): Promise<void>
    reveal(path: string): Promise<void>
  }
  devices: {
    list(full?: boolean): Promise<DeviceListResult>
    pair(udid: string, connection?: DeviceConnection): Promise<JobState>
    enableWifi(udid: string, connection?: DeviceConnection): Promise<JobState>
    install(request: InstallRequest): Promise<JobState>
  }
  sign: {
    start(options: SignOptions): Promise<JobState>
    cancel(jobId: string): Promise<boolean>
    pickDylibs(): Promise<string[]>
    pickOutput(defaultPath: string): Promise<string | null>
    checkOutput(path: string): Promise<boolean>
    preflight(request: PreflightRequest): Promise<PreflightResult>
  }
  jobs: {
    get(id: string): Promise<JobState | null>
    active(): Promise<JobState | null>
    logs(id: string): Promise<JobLogLine[]>
    onEvent(callback: (event: JobEvent) => void): () => void
  }
  dialog: {
    pickDirectory(): Promise<string | null>
    pickFile(options?: PickFileOptions): Promise<string | null>
  }
  shell: {
    openExternal(url: string): Promise<void>
  }
  getPathForFile(file: File): string
}

declare global {
  interface Window {
    studio: StudioApi
  }
}
