import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { DeviceListResult, PickCertFilesResult, StudioApi } from '@shared/api'
import type {
  AppMeta,
  CertAsset,
  EnvStatus,
  JobEvent,
  JobLogLine,
  JobState,
  PairingRecordFile,
  PreflightResult,
  StudioSettings,
  WindowState
} from '@shared/types'

function subscribe<T>(event: string, callback: (payload: T) => void): () => void {
  let unlisten: (() => void) | undefined
  let disposed = false
  void listen<T>(event, (payload) => callback(payload.payload)).then((fn) => {
    if (disposed) fn()
    else unlisten = fn
  })
  return () => {
    disposed = true
    unlisten?.()
  }
}

const api: StudioApi = {
  app: {
    meta: () => invoke<AppMeta>('app_meta'),
    windowState: () => invoke<WindowState>('window_state'),
    minimize: () => invoke<void>('window_minimize'),
    toggleMaximize: () => invoke<void>('window_toggle_maximize'),
    close: () => invoke<void>('window_close'),
    onWindowState: (callback) => subscribe<WindowState>('studio:window-state', callback),
    onOpenFile: (callback) => subscribe<string>('studio:open-file', callback),
    takeLaunchPaths: () => invoke<string[]>('take_launch_paths')
  },
  settings: {
    get: () => invoke<StudioSettings>('settings_get'),
    update: (patch) => invoke<StudioSettings>('settings_update', { patch })
  },
  env: {
    check: () => invoke<EnvStatus>('env_check')
  },
  diagnostics: {
    export: (text) => invoke<string | null>('diagnostics_export', { text })
  },
  ipa: {
    pick: () => invoke<string | null>('ipa_pick'),
    inspect: (path) => invoke('ipa_inspect', { path }),
    suggestOutput: (ipaPath, appName) =>
      invoke<string>('ipa_suggest_output', { ipaPath, appName: appName ?? null }),
    reveal: (path) => invoke<void>('ipa_reveal', { path })
  },
  certs: {
    list: () => invoke<CertAsset[]>('certs_list'),
    pickFiles: () => invoke<PickCertFilesResult | null>('certs_pick_files'),
    import: (request) => invoke<CertAsset>('certs_import', { request }),
    delete: (id) => invoke<void>('certs_delete', { id }),
    setActive: (id) => invoke<void>('certs_set_active', { id }),
    rename: (id, name) => invoke<CertAsset>('certs_rename', { id, name }),
    forgetPassword: (id) => invoke<void>('certs_forget_password', { id }),
    reveal: (id) => invoke<void>('certs_reveal', { id })
  },
  pairing: {
    list: () => invoke<PairingRecordFile[]>('pairing_list'),
    pickFile: () => invoke<string | null>('pairing_pick_file'),
    previewImport: (path, udid) =>
      invoke('pairing_preview_import', { path, udid: udid ?? null }),
    importFile: (path, udid, overwrite) =>
      invoke<PairingRecordFile>('pairing_import_file', {
        path,
        udid: udid ?? null,
        overwrite: overwrite ?? false
      }),
    exportRecord: (udid, kind) =>
      invoke<string | null>('pairing_export_record', { udid, kind: kind ?? null }),
    remove: (udid, kind) => invoke<void>('pairing_remove', { udid, kind: kind ?? null }),
    backup: (udid, kind) =>
      invoke<PairingRecordFile>('pairing_backup', { udid, kind: kind ?? null }),
    openFolder: () => invoke<void>('pairing_open_folder'),
    reveal: (path) => invoke<void>('pairing_reveal', { path })
  },
  devices: {
    list: (full) => invoke<DeviceListResult>('devices_list', { full: full ?? null }),
    pair: (udid, connection) =>
      invoke<JobState>('devices_pair', { udid, connection: connection ?? null }),
    enableWifi: (udid, connection) =>
      invoke<JobState>('devices_enable_wifi', { udid, connection: connection ?? null }),
    install: (request) => invoke<JobState>('devices_install', { request })
  },
  sign: {
    start: (options) => invoke<JobState>('sign_start', { options }),
    cancel: (jobId) => invoke<boolean>('jobs_cancel', { jobId }),
    pickDylibs: () => invoke<string[]>('sign_pick_dylibs'),
    pickOutput: (defaultPath) =>
      invoke<string | null>('sign_pick_output', { defaultPath: defaultPath ?? null }),
    checkOutput: (path) => invoke<boolean>('sign_output_exists', { path }),
    preflight: (request) => invoke<PreflightResult>('sign_preflight', { request })
  },
  jobs: {
    get: (id) => invoke<JobState | null>('jobs_get', { id }),
    active: () => invoke<JobState | null>('jobs_active'),
    logs: (id) => invoke<JobLogLine[]>('jobs_logs', { id }),
    onEvent: (callback) => subscribe<JobEvent>('studio:job-event', callback)
  },
  dialog: {
    pickDirectory: () => invoke<string | null>('dialog_pick_directory'),
    pickFile: (options) => invoke<string | null>('dialog_pick_file', { options: options ?? null })
  },
  shell: {
    openExternal: (url) => invoke<void>('shell_open_external', { url })
  },
  getPathForFile: (file) => (file as File & { path?: string }).path ?? ''
}

const host = window as typeof window & {
  studio?: StudioApi
  __TAURI_INTERNALS__?: unknown
}

function bridgeNativeDragAndDrop(): void {
  void getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload as unknown as { type: string; paths?: string[] }
    if (payload.type === 'enter' || payload.type === 'over') {
      window.dispatchEvent(new CustomEvent('studio:drag-state', { detail: true }))
      return
    }
    if (payload.type === 'leave') {
      window.dispatchEvent(new CustomEvent('studio:drag-state', { detail: false }))
      return
    }
    if (payload.type === 'drop') {
      window.dispatchEvent(new CustomEvent('studio:drag-state', { detail: false }))
      if (Array.isArray(payload.paths) && payload.paths.length > 0) {
        window.dispatchEvent(
          new CustomEvent('studio:paths-dropped', { detail: payload.paths })
        )
      }
    }
  })
}

if (typeof window !== 'undefined' && host.__TAURI_INTERNALS__ && !host.studio) {
  host.studio = api
  bridgeNativeDragAndDrop()
}
