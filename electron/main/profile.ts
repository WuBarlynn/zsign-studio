import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import forge from 'node-forge'
import plist from 'simple-plist'
import type { ProfileInfo } from '../../shared/types'

export interface P12Info {
  commonName: string
  teamId?: string
  organization?: string
  notBefore?: string
  notAfter?: string
  serial?: string
}

interface ForgeCert {
  subject: { getField: (name: string, type?: string) => { value?: string } | null }
  issuer: { getField: (name: string, type?: string) => { value?: string } | null }
  validity: { notBefore: Date; notAfter: Date }
  serialNumber: string
  getExtension?: (name: string) => unknown
}

function stringField(cert: ForgeCert, name: string): string | undefined {
  try {
    return cert.subject.getField(name)?.value ?? undefined
  } catch {
    return undefined
  }
}

function isCertificateAuthority(cert: ForgeCert): boolean {
  try {
    const ext = cert.getExtension?.('basicConstraints') as { cA?: boolean } | undefined
    return Boolean(ext?.cA)
  } catch {
    return false
  }
}

export function parseP12(buffer: Buffer, password: string): P12Info {
  let p12: forge.pkcs12.Pkcs12Pfx
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(buffer.toString('binary')))
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password)
  } catch {
    throw new Error('证书密码不正确，或文件不是有效的 .p12 证书')
  }

  const bags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []
  const certs = bags
    .map((bag) => bag.cert as unknown as ForgeCert | undefined)
    .filter((cert): cert is ForgeCert => Boolean(cert))

  if (certs.length === 0) {
    throw new Error('.p12 中不包含任何证书')
  }

  const leaf = certs.find((cert) => !isCertificateAuthority(cert)) ?? certs[0]
  return {
    commonName: stringField(leaf, 'CN') ?? '未命名证书',
    teamId: stringField(leaf, 'OU'),
    organization: stringField(leaf, 'O'),
    notBefore: leaf.validity.notBefore.toISOString(),
    notAfter: leaf.validity.notAfter.toISOString(),
    serial: leaf.serialNumber
  }
}

function parsePlistBuffer(buffer: Buffer): unknown {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zsign-plist-'))
  const file = path.join(tmp, 'data.plist')
  try {
    fs.writeFileSync(file, buffer)
    return plist.readFileSync(file)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export function extractProfilePlist(buffer: Buffer): Buffer | null {
  // Most .mobileprovision files embed an XML plist in a CMS envelope.
  const latin = buffer.toString('latin1')
  const start = latin.indexOf('<?xml')
  if (start >= 0) {
    const end = latin.lastIndexOf('</plist>')
    if (end > start) {
      return buffer.subarray(start, end + '</plist>'.length)
    }
  }

  if (latin.startsWith('bplist00')) {
    return buffer
  }

  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(buffer.toString('binary')))
    const message = forge.pkcs7.messageFromAsn1(asn1) as unknown as {
      content?: { getBytes: () => string }
    }
    if (message?.content) {
      const content = Buffer.from(message.content.getBytes(), 'binary')
      return content.length > 0 ? content : null
    }
  } catch {
    // fall through
  }
  return null
}

export function parseMobileProvision(buffer: Buffer): ProfileInfo {
  const plistBuffer = extractProfilePlist(buffer)
  if (!plistBuffer) {
    throw new Error('无法解析 .mobileprovision 描述文件')
  }

  let data: Record<string, unknown>
  try {
    const parsed = parsePlistBuffer(plistBuffer)
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('invalid plist')
    }
    data = parsed as Record<string, unknown>
  } catch {
    throw new Error('无法解析 .mobileprovision 中的 plist 内容')
  }

  const entitlements = (data.Entitlements ?? {}) as Record<string, unknown>
  const teams = Array.isArray(data.TeamIdentifier) ? (data.TeamIdentifier as string[]) : []
  const devices = Array.isArray(data.ProvisionedDevices) ? (data.ProvisionedDevices as string[]) : undefined
  const expiration = data.ExpirationDate instanceof Date ? data.ExpirationDate : undefined
  const creation = data.CreationDate instanceof Date ? data.CreationDate : undefined

  return {
    name: typeof data.Name === 'string' ? data.Name : undefined,
    uuid: typeof data.UUID === 'string' ? data.UUID : undefined,
    teamId: teams[0],
    teamName: typeof data.TeamName === 'string' ? data.TeamName : undefined,
    expiresAt: expiration?.toISOString(),
    createdAt: creation?.toISOString(),
    applicationIdentifier:
      typeof entitlements['application-identifier'] === 'string'
        ? (entitlements['application-identifier'] as string)
        : undefined,
    getTaskAllow: Boolean(entitlements['get-task-allow']),
    provisionedDevices: devices?.length,
    provisionsAllDevices: Boolean(data.ProvisionsAllDevices)
  }
}
