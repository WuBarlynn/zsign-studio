import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const isWindows = process.platform === 'win32'
export const exeSuffix = isWindows ? '.exe' : ''

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function dataDir(): string {
  return ensureDir(app.getPath('userData'))
}

export function logsDir(): string {
  return ensureDir(path.join(dataDir(), 'logs'))
}

export function logFile(): string {
  return path.join(logsDir(), 'zsign-studio.log')
}

export function certificatesDir(): string {
  return ensureDir(path.join(dataDir(), 'certificates'))
}

export function pairingLibraryDir(): string {
  return ensureDir(path.join(dataDir(), 'pairing'))
}

export function defaultOutputDir(): string {
  return ensureDir(path.join(dataDir(), 'output'))
}

export function tempRootDir(): string {
  return ensureDir(path.join(dataDir(), 'temp'))
}

export function cacheDir(): string {
  return ensureDir(path.join(dataDir(), 'cache'))
}

export function platformKey(): string {
  return `${process.platform}-${process.arch}`
}

export function resourceRoot(): string {
  const candidates = [
    path.join(app.getAppPath(), 'resources'),
    path.join(process.cwd(), 'resources'),
    process.resourcesPath
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'bin'))) {
      return candidate
    }
  }
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
}

/**
 * Packaged builds put binaries in resources/bin/<platform>-<arch>/.
 * Development builds use the same layout below the project resources folder.
 */
export function binRoot(): string {
  const base = path.join(resourceRoot(), 'bin')
  const keyed = path.join(base, platformKey())
  if (fs.existsSync(keyed)) {
    return keyed
  }
  return base
}

export function bundledZsignPath(): string {
  return path.join(binRoot(), `zsign${exeSuffix}`)
}

export function bundledBackendPath(): string {
  return path.join(binRoot(), 'pymobiledevice3', `pymobiledevice3${exeSuffix}`)
}

/**
 * Mirrors pymobiledevice3's own home-folder resolution:
 * legacy ~/.pymobiledevice3 wins, otherwise XDG data home on POSIX and
 * %USERPROFILE%\.pymobiledevice3 on Windows.
 */
export function pairingHomeDir(): string {
  const home = os.homedir()
  if (isWindows) {
    return ensureDir(path.join(home, '.pymobiledevice3'))
  }
  const legacy = path.join(home, '.pymobiledevice3')
  try {
    if (fs.statSync(legacy).isDirectory()) {
      return legacy
    }
  } catch {
    // not present
  }
  const xdg = process.env.XDG_DATA_HOME
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share')
  return ensureDir(path.join(base, 'pymobiledevice3'))
}

export function settingsFile(): string {
  return path.join(dataDir(), 'settings.json')
}

export function ensureAppDirs(): void {
  dataDir()
  logsDir()
  certificatesDir()
  pairingLibraryDir()
  defaultOutputDir()
  tempRootDir()
  cacheDir()
  pairingHomeDir()
}
