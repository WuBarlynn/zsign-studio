import fs from 'node:fs'
import path from 'node:path'
import plist from 'simple-plist'
import type { PairingRecordFile } from '../../shared/types'
import { pairingHomeDir, pairingLibraryDir, tempRootDir } from './paths'
import { exportPairRecord } from './backend'
import { error as logError, log } from './log'

const UDID_PATTERN = /^[0-9a-f]{8,}(?:-[0-9a-f]{8,})*$/i

function isValidUdid(value: string): boolean {
  return UDID_PATTERN.test(value) && value.replace(/-/g, '').length >= 8
}

function pairFileName(udid: string): string {
  return `${udid}.plist`
}

function safeReadPairRecord(file: string): Record<string, unknown> | null {
  try {
    const parsed = plist.readFileSync(file)
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>
    }
  } catch (err) {
    logError('failed to read pair record', file, err)
  }
  return null
}

function recordInfo(file: string): { size: number; modifiedAt: string; hostId?: string } {
  const stat = fs.statSync(file)
  const data = safeReadPairRecord(file)
  return {
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    hostId: typeof data?.HostID === 'string' ? (data.HostID as string) : undefined
  }
}

function localPairFiles(): string[] {
  const home = pairingHomeDir()
  let names: string[] = []
  try {
    names = fs.readdirSync(home)
  } catch {
    return []
  }
  return names
    .filter((name) => name.toLowerCase().endsWith('.plist') && !name.toLowerCase().startsWith('remote_'))
    .filter((name) => {
      const udid = name.slice(0, -'.plist'.length)
      return isValidUdid(udid)
    })
    .map((name) => path.join(home, name))
}

function libraryPairFiles(): string[] {
  const dir = pairingLibraryDir()
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => name.toLowerCase().endsWith('.plist'))
    .filter((name) => isValidUdid(name.slice(0, -'.plist'.length)))
    .map((name) => path.join(dir, name))
}

export function listPairingRecords(): PairingRecordFile[] {
  const local = new Map<string, string>()
  for (const file of localPairFiles()) {
    local.set(path.basename(file, '.plist'), file)
  }
  const library = new Map<string, string>()
  for (const file of libraryPairFiles()) {
    library.set(path.basename(file, '.plist'), file)
  }

  const records: PairingRecordFile[] = []
  for (const [udid, file] of local) {
    const info = recordInfo(file)
    records.push({
      udid,
      fileName: path.basename(file),
      path: file,
      size: info.size,
      modifiedAt: info.modifiedAt,
      hostId: info.hostId,
      source: 'local',
      backedUp: library.has(udid)
    })
  }
  for (const [udid, file] of library) {
    if (local.has(udid)) continue
    const info = recordInfo(file)
    records.push({
      udid,
      fileName: path.basename(file),
      path: file,
      size: info.size,
      modifiedAt: info.modifiedAt,
      hostId: info.hostId,
      source: 'imported',
      backedUp: true
    })
  }
  return records.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
}

function copyPairRecord(source: string, destination: string): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.copyFileSync(source, destination)
  try {
    fs.chmodSync(destination, 0o600)
  } catch {
    // Windows ignores POSIX modes
  }
}

export async function backupPairRecordAsync(udid: string): Promise<PairingRecordFile> {
  const homeFile = path.join(pairingHomeDir(), pairFileName(udid))
  let source = homeFile
  let tempFile: string | null = null
  if (!fs.existsSync(source)) {
    tempFile = path.join(tempRootDir(), `pair-export-${udid.replace(/[^a-zA-Z0-9-]/g, '_')}.plist`)
    await exportPairRecord(udid, tempFile)
    source = tempFile
  }
  try {
    const libraryFile = path.join(pairingLibraryDir(), pairFileName(udid))
    copyPairRecord(source, libraryFile)
    const info = recordInfo(libraryFile)
    log('pair record backed up', { udid })
    return {
      udid,
      fileName: path.basename(libraryFile),
      path: libraryFile,
      size: info.size,
      modifiedAt: info.modifiedAt,
      hostId: info.hostId,
      source: 'imported',
      backedUp: true
    }
  } finally {
    if (tempFile) fs.rmSync(tempFile, { force: true })
  }
}

export function importPairingFile(sourcePath: string): PairingRecordFile {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error('请选择有效的配对文件')
  }
  const data = safeReadPairRecord(sourcePath)
  if (!data) {
    throw new Error('无法读取配对文件，请选择 pymobiledevice3 / iTunes 生成的 .plist 配对记录')
  }
  const hasKeyMaterial =
    typeof data.HostPrivateKey === 'string' ||
    typeof data.HostCertificate === 'string' ||
    typeof data.DeviceCertificate === 'string'
  if (!hasKeyMaterial || typeof data.HostID !== 'string') {
    throw new Error('该 plist 不像是有效的配对记录（缺少 HostID / HostPrivateKey）')
  }

  const base = path.basename(sourcePath, path.extname(sourcePath)).replace(/^remote_/, '')
  let udid = base
  if (!isValidUdid(udid)) {
    const fromPlist =
      (typeof data.UDID === 'string' && data.UDID) ||
      (typeof data.UniqueDeviceID === 'string' && data.UniqueDeviceID) ||
      (typeof data.Identifier === 'string' && data.Identifier)
    if (typeof fromPlist === 'string' && isValidUdid(fromPlist)) {
      udid = fromPlist
    } else {
      throw new Error('无法从文件名判断设备 UDID，请把文件重命名为「设备UDID.plist」后再导入')
    }
  }

  const libraryFile = path.join(pairingLibraryDir(), pairFileName(udid))
  copyPairRecord(sourcePath, libraryFile)

  // Make the imported record usable immediately by placing it in the backend's
  // pairing-record store as well.
  const homeFile = path.join(pairingHomeDir(), pairFileName(udid))
  copyPairRecord(sourcePath, homeFile)

  const info = recordInfo(homeFile)
  log('pair record imported', { udid, sourcePath })
  return {
    udid,
    fileName: path.basename(libraryFile),
    path: libraryFile,
    size: info.size,
    modifiedAt: info.modifiedAt,
    hostId: info.hostId,
    source: 'imported',
    backedUp: true
  }
}

export function exportPairingRecord(udid: string, destination: string): void {
  const candidates = [
    path.join(pairingHomeDir(), pairFileName(udid)),
    path.join(pairingLibraryDir(), pairFileName(udid))
  ]
  const source = candidates.find((file) => fs.existsSync(file))
  if (!source) {
    throw new Error('没有找到该设备的配对文件')
  }
  copyPairRecord(source, destination)
  log('pair record exported', { udid, destination })
}

export function removePairingRecordFromLibrary(udid: string): void {
  const file = path.join(pairingLibraryDir(), pairFileName(udid))
  if (!fs.existsSync(file)) {
    throw new Error('配对库中没有该文件')
  }
  fs.rmSync(file, { force: true })
  log('pair record removed from library', { udid })
}
