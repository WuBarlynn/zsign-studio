import fs from 'node:fs'
import path from 'node:path'
import plist from 'simple-plist'
import type { PairingRecordFile, PairingRecordKind } from '../../shared/types'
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

function remotePairFileName(key: string): string {
  return `remote_${key.replace(/[^a-zA-Z0-9._-]/g, '_')}.plist`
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

function recordInfo(file: string): {
  size: number
  modifiedAt: string
  hostId?: string
  remoteId?: string
} {
  const stat = fs.statSync(file)
  const data = safeReadPairRecord(file)
  return {
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    hostId: typeof data?.HostID === 'string' ? (data.HostID as string) : undefined,
    remoteId: typeof data?.identifier === 'string' ? (data.identifier as string) : undefined
  }
}

interface PairFileEntry {
  key: string
  kind: PairingRecordKind
  file: string
}

function scanPairFiles(dir: string): PairFileEntry[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const entries: PairFileEntry[] = []
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.plist')) continue
    const base = name.slice(0, -'.plist'.length)
    if (base.toLowerCase().startsWith('remote_')) {
      const key = base.slice('remote_'.length)
      if (!key) continue
      entries.push({ key, kind: 'remote', file: path.join(dir, name) })
    } else if (isValidUdid(base)) {
      entries.push({ key: base, kind: 'classic', file: path.join(dir, name) })
    }
  }
  return entries
}

export function listPairingRecords(): PairingRecordFile[] {
  const local = new Map<string, PairFileEntry>()
  for (const entry of scanPairFiles(pairingHomeDir())) {
    local.set(`${entry.kind}:${entry.key}`, entry)
  }
  const library = new Map<string, PairFileEntry>()
  for (const entry of scanPairFiles(pairingLibraryDir())) {
    library.set(`${entry.kind}:${entry.key}`, entry)
  }

  const records: PairingRecordFile[] = []
  for (const [id, entry] of local) {
    const info = recordInfo(entry.file)
    records.push({
      udid: entry.key,
      kind: entry.kind,
      remoteId: entry.kind === 'remote' ? info.remoteId ?? entry.key : undefined,
      fileName: path.basename(entry.file),
      path: entry.file,
      size: info.size,
      modifiedAt: info.modifiedAt,
      hostId: info.hostId,
      source: 'local',
      backedUp: library.has(id)
    })
  }
  for (const [id, entry] of library) {
    if (local.has(id)) continue
    const info = recordInfo(entry.file)
    records.push({
      udid: entry.key,
      kind: entry.kind,
      remoteId: entry.kind === 'remote' ? info.remoteId ?? entry.key : undefined,
      fileName: path.basename(entry.file),
      path: entry.file,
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
      kind: 'classic',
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

export function importPairingFile(sourcePath: string, udidHint?: string): PairingRecordFile {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error('请选择有效的配对文件')
  }
  const data = safeReadPairRecord(sourcePath)
  if (!data) {
    throw new Error('无法读取配对文件，请选择有效的 .plist 配对记录')
  }
  const hint = udidHint && isValidUdid(udidHint) ? udidHint : undefined
  const base = path.basename(sourcePath, path.extname(sourcePath)).replace(/^remote_/, '')
  const remoteId = typeof data.identifier === 'string' ? data.identifier.trim() : ''
  const isRemotePairing =
    Boolean(remoteId) && data.public_key !== undefined && data.private_key !== undefined
  if (isRemotePairing) {
    if (!/^[0-9a-f-]{8,}$/i.test(remoteId)) {
      throw new Error('iOS 26 配对文件中的 identifier 无效')
    }
    const key = isValidUdid(base) ? base : hint ?? remoteId
    const fileName = remotePairFileName(key)
    const libraryFile = path.join(pairingLibraryDir(), fileName)
    copyPairRecord(sourcePath, libraryFile)
    const homeFile = path.join(pairingHomeDir(), fileName)
    copyPairRecord(sourcePath, homeFile)
    const info = recordInfo(homeFile)
    log('remote pair file imported', { key, remoteId, sourcePath, associated: key !== remoteId })
    return {
      udid: key,
      kind: 'remote',
      remoteId,
      fileName,
      path: libraryFile,
      size: info.size,
      modifiedAt: info.modifiedAt,
      source: 'imported',
      backedUp: true
    }
  }

  const hasKeyMaterial =
    typeof data.HostPrivateKey === 'string' ||
    typeof data.HostCertificate === 'string' ||
    typeof data.DeviceCertificate === 'string'
  if (!hasKeyMaterial || typeof data.HostID !== 'string') {
    throw new Error(
      '该 plist 不是有效的配对记录：经典记录需包含 HostID / HostPrivateKey；iOS 26 记录需包含 identifier / public_key / private_key'
    )
  }

  let udid = base
  if (!isValidUdid(udid)) {
    if (hint) {
      udid = hint
    } else {
      const fromPlist =
        (typeof data.UDID === 'string' && data.UDID) ||
        (typeof data.UniqueDeviceID === 'string' && data.UniqueDeviceID) ||
        (typeof data.Identifier === 'string' && data.Identifier)
      if (typeof fromPlist === 'string' && isValidUdid(fromPlist)) {
        udid = fromPlist
      } else {
        throw new Error(
          '无法判断配对文件对应的设备 UDID。请连接该设备后重新导入，或把文件重命名为「设备UDID.plist」/「remote_设备UDID.plist」'
        )
      }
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
    kind: 'classic',
    fileName: path.basename(libraryFile),
    path: libraryFile,
    size: info.size,
    modifiedAt: info.modifiedAt,
    hostId: info.hostId,
    source: 'imported',
    backedUp: true
  }
}

export function exportPairingRecord(
  udid: string,
  destination: string,
  kind?: PairingRecordKind
): void {
  const names =
    kind === 'remote'
      ? [remotePairFileName(udid), pairFileName(udid)]
      : kind === 'classic'
        ? [pairFileName(udid), remotePairFileName(udid)]
        : [pairFileName(udid), remotePairFileName(udid)]
  const candidates = [
    ...names.map((name) => path.join(pairingHomeDir(), name)),
    ...names.map((name) => path.join(pairingLibraryDir(), name))
  ]
  const source = candidates.find((file) => fs.existsSync(file))
  if (!source) {
    throw new Error('没有找到该设备的配对文件')
  }
  copyPairRecord(source, destination)
  log('pair record exported', { udid, destination })
}

export function removePairingRecordFromLibrary(
  udid: string,
  kind?: PairingRecordKind
): void {
  const names =
    kind === 'remote'
      ? [remotePairFileName(udid)]
      : kind === 'classic'
        ? [pairFileName(udid)]
        : [pairFileName(udid), remotePairFileName(udid)]
  let removed = false
  for (const name of names) {
    const file = path.join(pairingLibraryDir(), name)
    if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true })
      removed = true
    }
  }
  if (!removed) {
    throw new Error('配对库中没有该文件')
  }
  log('pair record removed from library', { udid, kind })
}
