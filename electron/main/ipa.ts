import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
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

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface NormalizedImage {
  mime: string
  data: Buffer
}

let crcTable: Uint32Array | null = null

function crc32(buffer: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const lengthBuffer = Buffer.alloc(4)
  lengthBuffer.writeUInt32BE(data.length, 0)
  const crcBuffer = Buffer.alloc(4)
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer])
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function convertCgbiPng(data: Buffer): Buffer | null {
  let offset = 8
  let ihdr: Buffer | null = null
  const idat: Buffer[] = []

  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset)
    const type = data.toString('ascii', offset + 4, offset + 8)
    const bodyStart = offset + 8
    const bodyEnd = bodyStart + length
    if (bodyEnd + 4 > data.length) break
    if (type === 'IHDR') ihdr = data.subarray(bodyStart, bodyEnd)
    if (type === 'IDAT') idat.push(data.subarray(bodyStart, bodyEnd))
    offset = bodyEnd + 4
    if (type === 'IEND') break
  }

  if (!ihdr || idat.length === 0) return null
  const width = ihdr.readUInt32BE(0)
  const height = ihdr.readUInt32BE(4)
  const bitDepth = ihdr[8]
  const colorType = ihdr[9]
  const interlace = ihdr[12]
  if (
    bitDepth !== 8 ||
    interlace !== 0 ||
    (colorType !== 6 && colorType !== 2) ||
    width === 0 ||
    height === 0 ||
    width * height > 16_000_000
  ) {
    return null
  }

  const compressed = Buffer.concat(idat)
  let raw: Buffer
  try {
    raw = zlib.inflateRawSync(compressed)
  } catch {
    try {
      raw = zlib.inflateSync(compressed)
    } catch {
      return null
    }
  }

  const bpp = colorType === 6 ? 4 : 3
  const rowSize = width * bpp
  const hasFilterBytes = raw.length >= height * (rowSize + 1)
  if (!hasFilterBytes && raw.length < height * rowSize) return null

  const pixels = Buffer.alloc(height * rowSize)
  if (hasFilterBytes) {
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (rowSize + 1)]
      const srcRow = y * (rowSize + 1) + 1
      const dstRow = y * rowSize
      const prevRow = (y - 1) * rowSize
      for (let i = 0; i < rowSize; i += 1) {
        const value = raw[srcRow + i]
        const left = i >= bpp ? pixels[dstRow + i - bpp] : 0
        const up = y > 0 ? pixels[prevRow + i] : 0
        const upLeft = y > 0 && i >= bpp ? pixels[prevRow + i - bpp] : 0
        let restored: number
        switch (filter) {
          case 0:
            restored = value
            break
          case 1:
            restored = value + left
            break
          case 2:
            restored = value + up
            break
          case 3:
            restored = value + Math.floor((left + up) / 2)
            break
          case 4:
            restored = value + paethPredictor(left, up, upLeft)
            break
          default:
            return null
        }
        pixels[dstRow + i] = restored & 0xff
      }
    }
  } else {
    raw.copy(pixels, 0, 0, height * rowSize)
  }

  const out = Buffer.alloc(height * (rowSize + 1))
  for (let y = 0; y < height; y += 1) {
    const dstRow = y * (rowSize + 1)
    out[dstRow] = 0
    for (let x = 0; x < width; x += 1) {
      const si = y * rowSize + x * bpp
      const di = dstRow + 1 + x * bpp
      const b = pixels[si]
      const g = pixels[si + 1]
      const r = pixels[si + 2]
      if (bpp === 4) {
        const a = pixels[si + 3]
        out[di] = a === 0 ? 0 : Math.min(255, Math.round((r * 255) / a))
        out[di + 1] = a === 0 ? 0 : Math.min(255, Math.round((g * 255) / a))
        out[di + 2] = a === 0 ? 0 : Math.min(255, Math.round((b * 255) / a))
        out[di + 3] = a
      } else {
        out[di] = r
        out[di + 1] = g
        out[di + 2] = b
      }
    }
  }

  const ihdrData = Buffer.alloc(13)
  ihdrData.writeUInt32BE(width, 0)
  ihdrData.writeUInt32BE(height, 4)
  ihdrData[8] = 8
  ihdrData[9] = colorType
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdrData),
    pngChunk('IDAT', zlib.deflateSync(out)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function normalizeImage(data: Buffer): NormalizedImage | null {
  if (data.length < 8) return null
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (data.includes(Buffer.from('CgBI'))) {
      const converted = convertCgbiPng(data)
      return converted ? { mime: 'image/png', data: converted } : null
    }
    return { mime: 'image/png', data }
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { mime: 'image/jpeg', data }
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', data }
  }
  if (data.toString('ascii', 0, 3) === 'GIF') {
    return { mime: 'image/gif', data }
  }
  return null
}

function findIconCandidates(
  zip: AdmZip,
  appFolder: string,
  info: Record<string, unknown>
): AdmZip.IZipEntry[] {
  const prefix = `Payload/${appFolder}/`
  const iconNames = collectIconNames(info)
  const named: AdmZip.IZipEntry[] = []
  const artwork: AdmZip.IZipEntry[] = []
  const loose: AdmZip.IZipEntry[] = []

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue
    const entryName = entry.entryName
    if (/^iTunesArtwork(?:@2x)?(?:\.(?:png|jpe?g))?$/i.test(entryName)) {
      artwork.push(entry)
      continue
    }
    if (!entryName.startsWith(prefix)) continue
    const relative = entryName.slice(prefix.length)
    if (relative.includes('/')) continue
    if (!/\.(png|jpe?g|webp)$/i.test(relative)) continue

    const base = path.basename(relative).replace(/\.(png|jpe?g|webp)$/i, '')
    const matchedByName = iconNames.some(
      (name) => base === name || base.startsWith(`${name}@`) || base.startsWith(`${name}~`)
    )
    const looksLikeIcon = /^(AppIcon|Icon)/i.test(base)
    if (matchedByName || looksLikeIcon) {
      named.push(entry)
    } else {
      loose.push(entry)
    }
  }

  const bySize = (a: AdmZip.IZipEntry, b: AdmZip.IZipEntry): number => b.header.size - a.header.size
  named.sort(bySize)
  artwork.sort(bySize)
  loose.sort(bySize)
  return [...named, ...artwork, ...loose]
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

  for (const entry of findIconCandidates(zip, appFolder, info)) {
    if (entry.header.size > 4 * 1024 * 1024) continue
    const data = entry.getData()
    if (data.length === 0) continue
    const image = normalizeImage(data)
    if (image) {
      infoResult.iconDataUrl = `data:${image.mime};base64,${image.data.toString('base64')}`
      break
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
