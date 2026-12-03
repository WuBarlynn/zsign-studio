import { BrowserWindow, app, dialog, ipcMain, nativeTheme, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type {
  DeviceConnection,
  ImportCertRequest,
  InstallRequest,
  PairingRecordKind,
  SignOptions,
  StudioSettings
} from '../../shared/types'
import { checkEnvironment } from './env'
import { inspectIpa, suggestOutputPath } from './ipa'
import {
  deleteCertificate,
  importCertificate,
  listCertificates,
  renameCertificate,
  setActiveCertificate
} from './certs'
import {
  backupPairRecordAsync,
  exportPairingRecord,
  importPairingFile,
  listPairingRecords,
  removePairingRecordFromLibrary
} from './pairing'
import { listDevices } from './backend'
import {
  startInstallOperation,
  startPairOperation,
  startSignOperation,
  startWifiOperation
} from './operations'
import { cancelJob, getActiveJob, getJob } from './jobs'
import { getSettings, updateSettings } from './settings'
import { ensureDir, pairingLibraryDir } from './paths'
import { error as logError } from './log'

function windowFor(sender: Electron.WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender)
}

function requireWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  const win = windowFor(event.sender)
  if (!win) throw new Error('窗口不可用')
  return win
}

function assertString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${name} 无效`)
  }
  return value
}

function registerHandle<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...(args as TArgs))
    } catch (err) {
      logError(`ipc ${channel} failed`, err)
      throw err
    }
  })
}

export function registerIpcHandlers(): void {
  registerHandle('app:meta', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged
  }))

  registerHandle('app:window-state', (event) => {
    const win = windowFor(event.sender)
    return {
      maximized: win?.isMaximized() ?? false,
      fullscreen: win?.isFullScreen() ?? false,
      platform: process.platform
    }
  })

  registerHandle('window:minimize', (event) => {
    windowFor(event.sender)?.minimize()
  })
  registerHandle('window:toggle-maximize', (event) => {
    const win = windowFor(event.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  registerHandle('window:close', (event) => {
    windowFor(event.sender)?.close()
  })

  registerHandle('settings:get', () => getSettings())
  registerHandle('settings:update', (_event, patch: Partial<StudioSettings>) => {
    if (patch.outputDir) {
      ensureDir(patch.outputDir)
    }
    const next = updateSettings(patch)
    if (patch.theme) {
      nativeTheme.themeSource = next.theme
    }
    return next
  })

  registerHandle('env:check', () => checkEnvironment())

  registerHandle('ipa:pick', async (event) => {
    const win = requireWindow(event)
    const result = await dialog.showOpenDialog(win, {
      title: '选择 IPA 文件',
      properties: ['openFile'],
      filters: [{ name: 'iOS 应用包', extensions: ['ipa'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  registerHandle('ipa:inspect', (_event, ipaPath: unknown) => inspectIpa(assertString(ipaPath, 'IPA 路径')))

  registerHandle('ipa:suggest-output', (_event, ipaPath: unknown, appName: unknown) =>
    suggestOutputPath(
      assertString(ipaPath, 'IPA 路径'),
      typeof appName === 'string' ? appName : undefined
    )
  )

  registerHandle('certs:list', () => listCertificates())

  registerHandle('certs:pick-files', async (event) => {
    const win = requireWindow(event)
    const p12 = await dialog.showOpenDialog(win, {
      title: '选择 .p12 证书',
      properties: ['openFile'],
      filters: [{ name: 'PKCS#12 证书', extensions: ['p12', 'pfx'] }]
    })
    if (p12.canceled || !p12.filePaths[0]) return null
    const profile = await dialog.showOpenDialog(win, {
      title: '选择 .mobileprovision 描述文件',
      properties: ['openFile'],
      filters: [{ name: '描述文件', extensions: ['mobileprovision'] }]
    })
    if (profile.canceled || !profile.filePaths[0]) return null
    return { p12Path: p12.filePaths[0], profilePath: profile.filePaths[0] }
  })

  registerHandle('certs:import', (_event, request: ImportCertRequest) => {
    if (!request || typeof request !== 'object') throw new Error('证书参数无效')
    return importCertificate({
      p12Path: assertString(request.p12Path, '证书路径'),
      profilePath: assertString(request.profilePath, '描述文件路径'),
      password: typeof request.password === 'string' ? request.password : '',
      displayName: request.displayName
    })
  })

  registerHandle('certs:delete', (_event, id: unknown) => {
    deleteCertificate(assertString(id, '证书 ID'))
  })

  registerHandle('certs:set-active', (_event, id: unknown) => {
    setActiveCertificate(assertString(id, '证书 ID'))
  })

  registerHandle('certs:rename', (_event, id: unknown, name: unknown) => {
    return renameCertificate(assertString(id, '证书 ID'), assertString(name, '名称'))
  })

  registerHandle('certs:reveal', (_event, id: unknown) => {
    const certId = assertString(id, '证书 ID')
    const asset = listCertificates().find((item) => item.id === certId)
    if (!asset) throw new Error('证书不存在')
    shell.showItemInFolder(asset.p12Path)
  })

  registerHandle('pairing:list', () => listPairingRecords())

  registerHandle('pairing:pick-file', async (event) => {
    const win = requireWindow(event)
    const result = await dialog.showOpenDialog(win, {
      title: '导入配对文件',
      properties: ['openFile'],
      filters: [{ name: '配对记录', extensions: ['plist'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  registerHandle('pairing:import-file', (_event, filePath: unknown, udidHint: unknown) =>
    importPairingFile(
      assertString(filePath, '配对文件路径'),
      typeof udidHint === 'string' ? udidHint : undefined
    )
  )

  registerHandle('pairing:backup', (_event, udid: unknown) =>
    backupPairRecordAsync(assertString(udid, 'UDID'))
  )

  registerHandle('pairing:export', async (event, udid: unknown, kind: unknown) => {
    const id = assertString(udid, 'UDID')
    const recordKind: PairingRecordKind | undefined =
      kind === 'remote' || kind === 'classic' ? kind : undefined
    const win = requireWindow(event)
    const result = await dialog.showSaveDialog(win, {
      title: '导出配对文件',
      defaultPath: path.join(app.getPath('downloads'), `${id}.plist`),
      filters: [{ name: '配对记录', extensions: ['plist'] }]
    })
    if (result.canceled || !result.filePath) return null
    exportPairingRecord(id, result.filePath, recordKind)
    return result.filePath
  })

  registerHandle('pairing:remove', (_event, udid: unknown, kind: unknown) => {
    const recordKind: PairingRecordKind | undefined =
      kind === 'remote' || kind === 'classic' ? kind : undefined
    removePairingRecordFromLibrary(assertString(udid, 'UDID'), recordKind)
  })

  registerHandle('pairing:open-folder', async () => {
    await shell.openPath(pairingLibraryDir())
  })

  registerHandle('devices:list', async () => {
    try {
      return { devices: await listDevices() }
    } catch (err) {
      return {
        devices: [],
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  registerHandle('devices:install', (_event, request: InstallRequest) => {
    if (!request || typeof request !== 'object') throw new Error('安装参数无效')
    return startInstallOperation({
      ipaPath: assertString(request.ipaPath, 'IPA 路径'),
      udid: assertString(request.udid, '设备 UDID'),
      connection: request.connection,
      productVersion: request.productVersion
    })
  })

  registerHandle('devices:pair', (_event, udid: unknown, connection: unknown) =>
    startPairOperation(
      assertString(udid, 'UDID'),
      typeof connection === 'string' ? (connection as DeviceConnection) : undefined
    )
  )

  registerHandle('devices:enable-wifi', (_event, udid: unknown, connection: unknown) =>
    startWifiOperation(
      assertString(udid, 'UDID'),
      typeof connection === 'string' ? (connection as DeviceConnection) : undefined
    )
  )

  registerHandle('sign:start', (_event, options: SignOptions) => {
    if (!options || typeof options !== 'object') throw new Error('签名参数无效')
    const normalized: SignOptions = {
      ...options,
      ipaPath: assertString(options.ipaPath, 'IPA 路径'),
      outputPath: assertString(options.outputPath, '输出路径'),
      dylibs: Array.isArray(options.dylibs) ? options.dylibs : [],
      zipLevel: Number.isFinite(options.zipLevel) ? options.zipLevel : 0
    }
    return startSignOperation(normalized)
  })

  registerHandle('sign:pick-dylibs', async (event) => {
    const win = requireWindow(event)
    const result = await dialog.showOpenDialog(win, {
      title: '选择要注入的 dylib',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '动态库', extensions: ['dylib'] }]
    })
    return result.canceled ? [] : result.filePaths
  })

  registerHandle('sign:pick-output', async (event, defaultPath: unknown) => {
    const win = requireWindow(event)
    const result = await dialog.showSaveDialog(win, {
      title: '选择签名输出位置',
      defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
      filters: [{ name: 'iOS 应用包', extensions: ['ipa'] }]
    })
    return result.canceled ? null : result.filePath
  })

  registerHandle('jobs:cancel', (_event, jobId: unknown) => cancelJob(assertString(jobId, '任务 ID')))

  registerHandle('jobs:get', (_event, jobId: unknown) => {
    if (typeof jobId !== 'string') return null
    const job = getJob(jobId) ?? getActiveJob()
    return job ? job.snapshot : null
  })

  registerHandle('dialog:pick-directory', async (event) => {
    const win = requireWindow(event)
    const result = await dialog.showOpenDialog(win, {
      title: '选择文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })

  registerHandle('dialog:pick-file', async (event, options: unknown) => {
    const win = requireWindow(event)
    const raw = options && typeof options === 'object' ? (options as { title?: unknown; extensions?: unknown }) : {}
    const extensions = Array.isArray(raw.extensions)
      ? raw.extensions.filter((value): value is string => typeof value === 'string' && Boolean(value))
      : []
    const result = await dialog.showOpenDialog(win, {
      title: typeof raw.title === 'string' ? raw.title : '选择文件',
      properties: ['openFile'],
      filters: extensions.length > 0 ? [{ name: '文件', extensions }] : undefined
    })
    return result.canceled ? null : result.filePaths[0]
  })

  registerHandle('shell:reveal', async (_event, target: unknown) => {
    const filePath = assertString(target, '路径')
    if (!fs.existsSync(filePath)) {
      throw new Error('路径不存在')
    }
    const stat = fs.statSync(filePath)
    if (stat.isDirectory()) {
      await shell.openPath(filePath)
    } else {
      shell.showItemInFolder(filePath)
    }
  })

  registerHandle('shell:open-external', async (_event, url: unknown) => {
    const value = assertString(url, '链接')
    if (!/^https?:\/\//i.test(value)) {
      throw new Error('只允许打开 http/https 链接')
    }
    await shell.openExternal(value)
  })
}
