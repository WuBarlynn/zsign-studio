import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import plist from 'simple-plist'
import type { IpaInfo } from '../../shared/types'
import { getSettings } from './settings'
import { defaultOutputDir } from './paths'

interface CacheEntry {
  mtimeMs: number
  size: number
  info: IpaInfo
}

const cache = new Map<string, CacheEntry>()

function readPlistBuffer(buffer: Buffer): Record<string, unknown> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zsign-ipa-'))
  const file = path.join(tmp, 'Info.plist')
  try {
    fs.writeFileSync(file, buffer)
    return plist.readFileSync(file) as Record<string, unknown>
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function collectIconNames(info: Record<string, unknown>): string[] {
  const names: string[] = []
  const add = (value: unknown): void => {
    if (typeof value === 'string') names.push(value)
  }

  const icons = info.CFBundleIcons as Record<string, unknown> | undefined
  const primary = icons?.CFBundlePrimaryIcon as Record<string, unknown> | undefined
  if (primary) {
    const files = primary.CFBundleIconFiles
    if (Array.isArray(files)) files.forEach(add)
    add(primary.CFBundleIconName)
  }
  const ipadIcons = info['CFBundleIcons~ipad'] as Record<string, unknown> | undefined
  const ipadPrimary = ipadIcons?.CFBundlePrimaryIcon as Record<string, unknown> | undefined
  if (ipadPrimary) {
    const files = ipadPrimary.CFBundleIconFiles
    if (Array.isArray(files)) files.forEach(add)
  }
  if (Array.isArray(info.CFBundleIconFiles)) {
    info.CFBundleIconFiles.forEach(add)
  }
  add(info.CFBundleIconName)

  const unique: string[] = []
  for (const name of names) {
    if (name && !unique.includes(name)) unique.push(name)
  }
  return unique
}

function findIcon(zip: AdmZip, appFolder: string, info: Record<string, unknown>): string | undefined {
  const prefix = `Payload/${appFolder}/`
  const iconNames = collectIconNames(info)
  const candidates: AdmZip.IZipEntry[] = []

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !entry.entryName.startsWith(prefix)) continue
    const relative = entry.entryName.slice(prefix.length)
    if (relative.includes('/')) continue
    if (!/\.png$/i.test(relative)) continue

    const base = path.basename(relative, '.png')
    const matchedByName = iconNames.some((name) => base === name || base.startsWith(`${name}@`) || base.startsWith(`${name}~`))
    const looksLikeIcon = /^(AppIcon|Icon)/i.test(base)
    if (matchedByName || looksLikeIcon) {
      candidates.push(entry)
    }
  }

  if (candidates.length === 0) return undefined
  candidates.sort((a, b) => b.header.size - a.header.size)
  const best = candidates[0]
  if (best.header.size > 2 * 1024 * 1024) return undefined
  return best.entryName
}

export function inspectIpa(ipaPath: string): IpaInfo {
  const absolute = path.resolve(ipaPath)
  const stat = fs.statSync(absolute)
  if (!stat.isFile()) {
    throw new Error('请选择 .ipa 文件')
  }

  const cached = cache.get(absolute)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.info
  }

  let zip: AdmZip
  try {
    zip = new AdmZip(absolute)
  } catch {
    throw new Error('无法读取 IPA，文件可能已损坏')
  }

  const entries = zip.getEntries()
  let infoEntry: AdmZip.IZipEntry | undefined
  let appFolder = ''
  for (const entry of entries) {
    const match = /^Payload\/([^/]+\.app)\/Info\.plist$/i.exec(entry.entryName)
    if (match) {
      infoEntry = entry
      appFolder = match[1]
      break
    }
  }
  if (!infoEntry) {
    throw new Error('IPA 中未找到 Payload/*.app/Info.plist，不是有效的 iOS 应用包')
  }

  let info: Record<string, unknown>
  try {
    info = readPlistBuffer(infoEntry.getData())
  } catch {
    throw new Error('无法解析 IPA 中的 Info.plist')
  }

  const baseName = path.basename(absolute, path.extname(absolute))
  const displayName =
    asString(info.CFBundleDisplayName) ??
    asString(info.CFBundleName) ??
    appFolder.replace(/\.app$/i, '') ??
    baseName

  const infoResult: IpaInfo = {
    path: absolute,
    fileName: path.basename(absolute),
    size: stat.size,
    bundleId: asString(info.CFBundleIdentifier) ?? '未知',
    name: displayName,
    version: asString(info.CFBundleShortVersionString) ?? asString(info.CFBundleVersion) ?? '1.0',
    build: asString(info.CFBundleVersion) ?? '1',
    minOs: asString(info.MinimumOSVersion),
    executable: asString(info.CFBundleExecutable),
    appFolderName: appFolder
  }

  const iconEntryName = findIcon(zip, appFolder, info)
  if (iconEntryName) {
    const entry = zip.getEntry(iconEntryName)
    if (entry) {
      const data = entry.getData()
      if (data.length <= 2 * 1024 * 1024) {
        infoResult.iconDataUrl = `data:image/png;base64,${data.toString('base64')}`
      }
    }
  }

  cache.set(absolute, { mtimeMs: stat.mtimeMs, size: stat.size, info: infoResult })
  return infoResult
}

function sanitizeFileName(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

export function suggestOutputPath(ipaPath: string, appName?: string): string {
  const settings = getSettings()
  const dir = settings.outputDir || defaultOutputDir()
  fs.mkdirSync(dir, { recursive: true })
  const base = sanitizeFileName(appName || path.basename(ipaPath, path.extname(ipaPath))) || 'App'
  let candidate = path.join(dir, `${base}-signed.ipa`)
  let index = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}-signed-${index}.ipa`)
    index += 1
  }
  return candidate
}
