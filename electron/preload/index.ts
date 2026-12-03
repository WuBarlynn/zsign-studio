import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { StudioApi } from '../../shared/api'
import type { JobEvent, WindowState } from '../../shared/types'

const api: StudioApi = {
  app: {
    meta: () => ipcRenderer.invoke('app:meta'),
    windowState: () => ipcRenderer.invoke('app:window-state'),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    onWindowState: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: WindowState): void => callback(state)
      ipcRenderer.on('studio:window-state', listener)
      return () => ipcRenderer.removeListener('studio:window-state', listener)
    },
    onOpenFile: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, filePath: string): void => callback(filePath)
      ipcRenderer.on('studio:open-file', listener)
      return () => ipcRenderer.removeListener('studio:open-file', listener)
    }
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch)
  },
  env: {
    check: () => ipcRenderer.invoke('env:check')
  },
  ipa: {
    pick: () => ipcRenderer.invoke('ipa:pick'),
    inspect: (path) => ipcRenderer.invoke('ipa:inspect', path),
    suggestOutput: (ipaPath, appName) => ipcRenderer.invoke('ipa:suggest-output', ipaPath, appName),
    reveal: (path) => ipcRenderer.invoke('shell:reveal', path)
  },
  certs: {
    list: () => ipcRenderer.invoke('certs:list'),
    pickFiles: () => ipcRenderer.invoke('certs:pick-files'),
    import: (request) => ipcRenderer.invoke('certs:import', request),
    delete: (id) => ipcRenderer.invoke('certs:delete', id),
    setActive: (id) => ipcRenderer.invoke('certs:set-active', id),
    rename: (id, name) => ipcRenderer.invoke('certs:rename', id, name),
    reveal: (id) => ipcRenderer.invoke('certs:reveal', id)
  },
  pairing: {
    list: () => ipcRenderer.invoke('pairing:list'),
    pickFile: () => ipcRenderer.invoke('pairing:pick-file'),
    importFile: (path, udid) => ipcRenderer.invoke('pairing:import-file', path, udid),
    exportRecord: (udid, kind) => ipcRenderer.invoke('pairing:export', udid, kind),
    remove: (udid, kind) => ipcRenderer.invoke('pairing:remove', udid, kind),
    backup: (udid) => ipcRenderer.invoke('pairing:backup', udid),
    openFolder: () => ipcRenderer.invoke('pairing:open-folder'),
    reveal: (path) => ipcRenderer.invoke('shell:reveal', path)
  },
  devices: {
    list: () => ipcRenderer.invoke('devices:list'),
    pair: (udid, connection) => ipcRenderer.invoke('devices:pair', udid, connection),
    enableWifi: (udid, connection) => ipcRenderer.invoke('devices:enable-wifi', udid, connection),
    install: (request) => ipcRenderer.invoke('devices:install', request)
  },
  sign: {
    start: (options) => ipcRenderer.invoke('sign:start', options),
    cancel: (jobId) => ipcRenderer.invoke('jobs:cancel', jobId),
    pickDylibs: () => ipcRenderer.invoke('sign:pick-dylibs'),
    pickOutput: (defaultPath) => ipcRenderer.invoke('sign:pick-output', defaultPath)
  },
  jobs: {
    get: (id) => ipcRenderer.invoke('jobs:get', id),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: JobEvent): void => callback(payload)
      ipcRenderer.on('studio:job-event', listener)
      return () => ipcRenderer.removeListener('studio:job-event', listener)
    }
  },
  dialog: {
    pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
    pickFile: (options) => ipcRenderer.invoke('dialog:pick-file', options)
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:open-external', url)
  },
  getPathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('studio', api)
