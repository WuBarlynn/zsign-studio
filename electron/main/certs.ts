import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import type { CertAsset, ImportCertRequest, ProfileInfo } from '../../shared/types'
import { certificatesDir } from './paths'
import { getSettings, updateSettings } from './settings'
import { parseP12, parseMobileProvision } from './profile'
import { error as logError, log } from './log'

interface CertMeta {
  id: string
  displayName: string
  createdAt: string
  p12File: string
  profileFile: string
  passwordEnc?: string | null
  requiresPassword: boolean
  commonName: string
  teamId?: string
  organization?: string
  notBefore?: string
  notAfter?: string
  serial?: string
  profile: ProfileInfo
}

function certDir(id: string): string {
  return path.join(certificatesDir(), id)
}

function metaPath(id: string): string {
  return path.join(certDir(id), 'meta.json')
}

function readMeta(id: string): CertMeta | null {
  try {
    return JSON.parse(fs.readFileSync(metaPath(id), 'utf8')) as CertMeta
  } catch {
    return null
  }
}

function writeMeta(meta: CertMeta): void {
  fs.writeFileSync(metaPath(meta.id), JSON.stringify(meta, null, 2), 'utf8')
}

function encryptPassword(password: string): string | null {
  if (!password) return null
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    return safeStorage.encryptString(password).toString('base64')
  } catch (err) {
    logError('failed to encrypt certificate password', err)
    return null
  }
}

export function decryptPassword(meta: Pick<CertMeta, 'passwordEnc'>): string | null {
  if (!meta.passwordEnc) return null
  try {
    return safeStorage.decryptString(Buffer.from(meta.passwordEnc, 'base64'))
  } catch (err) {
    logError('failed to decrypt certificate password', err)
    return null
  }
}

function toAsset(meta: CertMeta): CertAsset {
  const activeId = getSettings().activeCertId
  return {
    id: meta.id,
    displayName: meta.displayName,
    commonName: meta.commonName,
    teamId: meta.teamId,
    organization: meta.organization,
    notBefore: meta.notBefore,
    notAfter: meta.notAfter,
    serial: meta.serial,
    p12Path: path.join(certDir(meta.id), meta.p12File),
    profilePath: path.join(certDir(meta.id), meta.profileFile),
    profile: meta.profile,
    requiresPassword: meta.requiresPassword,
    hasStoredPassword: Boolean(meta.passwordEnc),
    createdAt: meta.createdAt,
    isActive: activeId === meta.id
  }
}

export function listCertificates(): CertAsset[] {
  const root = certificatesDir()
  const entries = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  const result: CertAsset[] = []
  for (const entry of entries) {
    const meta = readMeta(entry.name)
    if (!meta) continue
    if (!fs.existsSync(path.join(certDir(meta.id), meta.p12File))) continue
    if (!fs.existsSync(path.join(certDir(meta.id), meta.profileFile))) continue
    result.push(toAsset(meta))
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function importCertificate(req: ImportCertRequest): CertAsset {
  if (!req.p12Path || !fs.existsSync(req.p12Path)) {
    throw new Error('请选择有效的 .p12 证书文件')
  }
  if (!req.profilePath || !fs.existsSync(req.profilePath)) {
    throw new Error('请选择有效的 .mobileprovision 描述文件')
  }

  const p12Buffer = fs.readFileSync(req.p12Path)
  const profileBuffer = fs.readFileSync(req.profilePath)
  const profile = parseMobileProvision(profileBuffer)

  let password = req.password ?? ''
  let requiresPassword = false
  let p12Info
  try {
    p12Info = parseP12(p12Buffer, '')
    password = ''
  } catch {
    requiresPassword = true
    if (!password) {
      throw new Error('该 .p12 受密码保护，请填写证书密码后重试')
    }
    p12Info = parseP12(p12Buffer, password)
  }

  const id = randomUUID()
  const dir = certDir(id)
  fs.mkdirSync(dir, { recursive: true })

  const p12File = 'identity.p12'
  const profileFile = 'profile.mobileprovision'
  try {
    fs.copyFileSync(req.p12Path, path.join(dir, p12File))
    fs.copyFileSync(req.profilePath, path.join(dir, profileFile))

    const meta: CertMeta = {
      id,
      displayName:
        req.displayName?.trim() ||
        profile.name ||
        p12Info.commonName ||
        path.basename(req.p12Path, path.extname(req.p12Path)),
      createdAt: new Date().toISOString(),
      p12File,
      profileFile,
      passwordEnc: encryptPassword(password),
      requiresPassword,
      commonName: p12Info.commonName,
      teamId: p12Info.teamId ?? profile.teamId,
      organization: p12Info.organization,
      notBefore: p12Info.notBefore,
      notAfter: p12Info.notAfter,
      serial: p12Info.serial,
      profile
    }
    writeMeta(meta)

    const settings = getSettings()
    const exists = listCertificates().some((cert) => cert.id === settings.activeCertId)
    if (!exists) {
      updateSettings({ activeCertId: id })
    }
    log('certificate imported', { id, commonName: p12Info.commonName, teamId: meta.teamId })
    return toAsset(meta)
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

export function deleteCertificate(id: string): void {
  const meta = readMeta(id)
  if (!meta) {
    throw new Error('证书不存在')
  }
  fs.rmSync(certDir(id), { recursive: true, force: true })
  if (getSettings().activeCertId === id) {
    const remaining = listCertificates()
    updateSettings({ activeCertId: remaining[0]?.id })
  }
  log('certificate deleted', { id })
}

export function setActiveCertificate(id: string): void {
  const meta = readMeta(id)
  if (!meta) throw new Error('证书不存在')
  updateSettings({ activeCertId: id })
}

export function renameCertificate(id: string, displayName: string): CertAsset {
  const meta = readMeta(id)
  if (!meta) throw new Error('证书不存在')
  const clean = displayName.trim()
  if (!clean) throw new Error('名称不能为空')
  meta.displayName = clean
  writeMeta(meta)
  return toAsset(meta)
}

export function getCertificateMetaPath(id: string): string {
  return metaPath(id)
}

export function getSigningMaterial(
  id: string,
  passwordOverride?: string
): { asset: CertAsset; password: string } {
  const meta = readMeta(id)
  if (!meta) throw new Error('证书不存在')
  let password = passwordOverride?.trim() ? passwordOverride : decryptPassword(meta)
  if (password === null) {
    password = ''
  }
  if (meta.requiresPassword && !password) {
    throw new Error('该证书受密码保护，请填写证书密码')
  }
  return { asset: toAsset(meta), password }
}

export { type CertMeta }
