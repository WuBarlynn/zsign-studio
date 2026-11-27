import { app, BrowserWindow, Menu, nativeTheme, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { MenuItemConstructorOptions } from 'electron'
import type { WindowState } from '../../shared/types'
import { registerIpcHandlers } from './ipc'
import { ensureAppDirs } from './paths'
import { getSettings } from './settings'
import { cancelJob, getActiveJob } from './jobs'
import { error as logError, log } from './log'

const isMac = process.platform === 'darwin'
let mainWindow: BrowserWindow | null = null
let pendingOpenFile: string | null = null

app.setName('ZSign Studio')

function isIpaArgument(value: string): boolean {
  return value.toLowerCase().endsWith('.ipa') && fs.existsSync(value)
}

function findIpaArgument(argv: string[]): string | null {
  for (const arg of argv.slice(1)) {
    if (!arg.startsWith('-') && isIpaArgument(arg)) {
      return path.resolve(arg)
    }
  }
  return null
}

function sendOpenFile(filePath: string): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('studio:open-file', filePath)
  } else {
    pendingOpenFile = filePath
  }
}

function currentWindowState(win: BrowserWindow): WindowState {
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    platform: process.platform
  }
}

function appIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'resources', 'icon.png')
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 840,
    minHeight: 590,
    show: false,
    backgroundColor: '#f6f6f3',
    title: 'ZSign Studio',
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : undefined,
    trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
    autoHideMenuBar: true,
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      spellcheck: false
    }
  })

  mainWindow = win

  win.once('ready-to-show', () => {
    win.show()
  })

  const pushWindowState = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send('studio:window-state', currentWindowState(win))
    }
  }
  win.on('maximize', pushWindowState)
  win.on('unmaximize', pushWindowState)
  win.on('enter-full-screen', pushWindowState)
  win.on('leave-full-screen', pushWindowState)
  win.on('focus', pushWindowState)

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL()
    if (url !== current) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
    }
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  win.webContents.on('did-finish-load', () => {
    if (pendingOpenFile) {
      const file = pendingOpenFile
      pendingOpenFile = null
      // Give the renderer a tick to install its open-file listener.
      setTimeout(() => {
        if (!win.isDestroyed()) {
          win.webContents.send('studio:open-file', file)
        }
      }, 350)
    }
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  return win
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = []
  if (isMac) {
    template.push({ role: 'appMenu' })
  }
  template.push(
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'zsign 项目主页',
          click: () => {
            void shell.openExternal('https://github.com/zhlynn/zsign')
          }
        },
        {
          label: 'pymobiledevice3 项目主页',
          click: () => {
            void shell.openExternal('https://github.com/doronz88/pymobiledevice3')
          }
        }
      ]
    }
  )
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const file = findIpaArgument(argv)
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    if (file) sendOpenFile(file)
  })

  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    if (filePath.toLowerCase().endsWith('.ipa')) {
      sendOpenFile(filePath)
    }
  })

  app.whenReady().then(() => {
    ensureAppDirs()
    const settings = getSettings()
    nativeTheme.themeSource = settings.theme
    registerIpcHandlers()
    buildMenu()
    createWindow()

    const initialFile = findIpaArgument(process.argv)
    if (initialFile) pendingOpenFile = initialFile

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (!isMac) {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    const job = getActiveJob()
    if (job) cancelJob(job.id)
  })
}

process.on('uncaughtException', (err) => {
  logError('uncaught exception', err)
})

process.on('unhandledRejection', (reason) => {
  logError('unhandled rejection', reason)
})

log('app started', { platform: process.platform, arch: process.arch })
