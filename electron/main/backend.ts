import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DeviceConnection, IosDevice } from '../../shared/types'
import { deviceMarketingName } from '../../shared/device-names'
import { getSettings } from './settings'
import { bundledBackendPath, tempRootDir } from './paths'
import { runCommand, tailLines, type RunOptions, type RunResult } from './exec'
import { error as logError, log } from './log'
import type { Job } from './jobs'

export function backendPath(): string {
  const override = getSettings().backendPath?.trim()
  if (override) {
    return override
  }
  return bundledBackendPath()
}

export function backendExists(): boolean {
  const file = backendPath()
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export function runBackend(args: string[], options: RunOptions = {}): Promise<RunResult> {
  const binary = backendPath()
  if (!fs.existsSync(binary)) {
    return Promise.reject(
      new Error(`未找到 pymobiledevice3 后端：${binary}。请重新安装应用，或在设置中指定后端路径。`)
    )
  }
  return runCommand(binary, ['--no-color', ...args], options)
}

export async function getBackendVersion(): Promise<string> {
  const result = await runBackend(['version'], { timeoutMs: 45_000 })
  if (result.code !== 0) {
    throw new Error(tailLines(result.stderr || result.stdout, 4) || 'pymobiledevice3 无法启动')
  }
  const text = `${result.stdout}\n${result.stderr}`.trim()
  const match = /(\d+\.\d+\.\d+)/.exec(text)
  return match ? match[1] : text.split(/\r?\n/).pop() || 'unknown'
}

interface RawDevice {
  Identifier?: string
  UniqueDeviceID?: string
  DeviceName?: string | null
  DeviceClass?: string | null
  ProductType?: string | null
  ProductVersion?: string | null
  BuildVersion?: string | null
  ConnectionType?: string | null
}

function normalizeConnection(value: unknown): DeviceConnection {
  if (typeof value !== 'string') return 'unknown'
  const lower = value.toLowerCase()
  if (lower.includes('usb')) return 'USB'
  if (lower.includes('network') || lower.includes('wifi') || lower.includes('wi-fi')) return 'Network'
  return 'unknown'
}

function mapDevice(raw: RawDevice): IosDevice | null {
  const udid = raw.Identifier ?? raw.UniqueDeviceID
  if (!udid) return null
  const productType = raw.ProductType ?? ''
  return {
    udid,
    name: raw.DeviceName || 'iOS 设备',
    deviceClass: raw.DeviceClass ?? 'iPhone',
    productType,
    productVersion: raw.ProductVersion ?? '',
    buildVersion: raw.BuildVersion ?? '',
    connection: normalizeConnection(raw.ConnectionType),
    modelName: deviceMarketingName(productType)
  }
}

function parseDeviceList(stdout: string): IosDevice[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // Some versions may prepend log lines; try the last JSON array.
    const start = trimmed.lastIndexOf('[')
    if (start < 0) throw new Error('无法解析设备列表输出')
    parsed = JSON.parse(trimmed.slice(start))
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .map((item) => (item && typeof item === 'object' ? mapDevice(item as RawDevice) : null))
    .filter((item): item is IosDevice => Boolean(item))
}

export async function listDevices(): Promise<IosDevice[]> {
  const result = await runBackend(['usbmux', 'list'], { timeoutMs: 40_000 })
  if (result.code === 0) {
    try {
      return parseDeviceList(result.stdout)
    } catch (err) {
      logError('failed to parse usbmux list', err)
    }
  }

  const simple = await runBackend(['usbmux', 'list', '--simple'], { timeoutMs: 20_000 })
  if (simple.code === 0) {
    try {
      const parsed = JSON.parse(simple.stdout.trim() || '[]') as unknown
      if (Array.isArray(parsed)) {
        return parsed
          .filter((udid): udid is string => typeof udid === 'string')
          .map((udid) => ({
            udid,
            name: 'iOS 设备',
            deviceClass: 'iPhone',
            productType: '',
            productVersion: '',
            buildVersion: '',
            connection: 'unknown' as const,
            modelName: 'iOS 设备'
          }))
      }
    } catch {
      // fall through
    }
  }

  const message = tailLines(result.stderr || result.stdout || simple.stderr || simple.stdout, 6)
  throw new Error(message || '无法获取设备列表，请确认已安装 usbmuxd / Apple 移动设备支持')
}

interface PairRecordProbe {
  path: string | null
  error?: string
}

async function probePairRecord(udid: string, job: Job): Promise<PairRecordProbe> {
  const temp = tempPairFile(udid)
  fs.rmSync(temp, { force: true })
  try {
    const result = await runBackend(['lockdown', 'save-pair-record', temp, '--udid', udid], {
      timeoutMs: 30_000,
      signal: job.signal,
      onLine: (line, stream) => job.log(line, stream)
    })
    if (result.canceled) throw new Error('操作已取消')
    if (result.code === 0 && fs.existsSync(temp) && fs.statSync(temp).size > 100) {
      return { path: temp }
    }
    const error = tailLines(result.stderr || result.stdout, 6) || '本机没有该设备的配对记录'
    fs.rmSync(temp, { force: true })
    return { path: null, error }
  } catch (err) {
    fs.rmSync(temp, { force: true })
    return { path: null, error: err instanceof Error ? err.message : String(err) }
  }
}

function friendlyPairError(raw: string): string {
  const text = raw.toLowerCase()
  if (text.includes('userdenied') || text.includes('denied pairing') || text.includes('user denied')) {
    return '设备上拒绝了配对。请重试，并在设备弹窗中点击“信任”。'
  }
  if (text.includes('pending') || text.includes('timeout') || text.includes('timed out')) {
    return '未在设备上确认配对。请保持设备解锁，并在“信任此电脑”弹窗中点击“信任”。'
  }
  if (text.includes('network') && text.includes('pair')) {
    return '设备当前通过 Wi-Fi 连接。配对必须使用 USB 数据线，请插线后重试。'
  }
  if (text.includes('devicepublickey') || text.includes('pairingerror')) {
    return '无法读取设备配对密钥。设备可能已与另一台电脑配对、处于锁定状态或连接不稳定；请解锁并重新插拔 USB 后重试。'
  }
  if (text.includes('nodeviceconnected') || text.includes('no device') || text.includes('not found')) {
    return '未找到设备，请确认 USB 数据线已连接、设备已解锁。'
  }
  if (text.includes('already paired')) {
    return '设备已与本机配对，无需重复配对。'
  }
  return raw || '配对失败。请确认设备已解锁，并在“信任此电脑”弹窗中点击“信任”。'
}

export async function pairDevice(
  udid: string,
  job: Job,
  connection?: DeviceConnection
): Promise<void> {
  if (connection && connection !== 'USB') {
    throw new Error('配对需要通过 USB 数据线连接设备。请插上数据线后重试。')
  }

  job.log('检查设备是否已有可复用的配对记录…', 'system')
  const existing = await probePairRecord(udid, job)
  if (existing.path) {
    fs.rmSync(existing.path, { force: true })
    job.log('本机已有该设备的配对记录，无需重新配对。', 'system')
    log('device already paired', { udid })
    return
  }

  job.log('设备尚未配对，开始配对。请解锁设备，并在弹窗中点击“信任此电脑”。', 'system')
  const result = await runBackend(['lockdown', 'pair', '--udid', udid], {
    timeoutMs: 180_000,
    signal: job.signal,
    onLine: (line, stream) => job.log(line, stream)
  })
  if (result.canceled) throw new Error('配对已取消')
  if (result.timedOut) {
    throw new Error('配对超时。请保持设备解锁，并在“信任此电脑”弹窗中点击“信任”。')
  }
  if (result.code !== 0) {
    // Some devices complete pairing but the CLI still exits non-zero. Probe again
    // before reporting a failure.
    const retry = await probePairRecord(udid, job)
    if (retry.path) {
      fs.rmSync(retry.path, { force: true })
      job.log('配对记录已生成，按配对成功处理。', 'system')
      log('device paired after probe retry', { udid })
      return
    }
    const raw = tailLines(result.stderr || result.stdout, 10)
    throw new Error(friendlyPairError(raw))
  }
  log('device paired', { udid })
}

export async function enableWifiConnections(
  udid: string,
  job: Job,
  connection?: DeviceConnection
): Promise<void> {
  if (connection && connection !== 'USB') {
    throw new Error('开启无线连接需要通过 USB 数据线连接设备。请插上数据线后重试。')
  }

  job.log('检查配对状态…', 'system')
  const probe = await probePairRecord(udid, job)
  if (!probe.path) {
    throw new Error(
      `设备尚未配对，无法开启无线连接。请先在「设备」页用 USB 完成配对。${
        probe.error ? `\n${probe.error}` : ''
      }`
    )
  }
  fs.rmSync(probe.path, { force: true })

  job.log('读取当前无线连接状态…', 'system')
  const current = await runBackend(['lockdown', 'wifi-connections', '--udid', udid], {
    timeoutMs: 30_000,
    signal: job.signal,
    onLine: (line, stream) => job.log(line, stream)
  }).catch(() => null)
  if (current && current.code === 0) {
    try {
      const parsed = JSON.parse(current.stdout.trim()) as { EnableWifiConnections?: boolean }
      if (parsed.EnableWifiConnections === true) {
        job.log('当前无线连接状态：已开启', 'system')
        job.log('无线连接本来就是开启状态，无需重复设置。请直接刷新设备列表。', 'system')
        return
      }
      if (parsed.EnableWifiConnections === false) {
        job.log('当前无线连接状态：未开启', 'system')
      }
    } catch {
      // Non-JSON output is fine; continue with the set command.
    }
  }

  job.log('正在开启无线连接…', 'system')
  const result = await runBackend(['lockdown', 'wifi-connections', 'on', '--udid', udid], {
    timeoutMs: 60_000,
    signal: job.signal,
    onLine: (line, stream) => job.log(line, stream)
  })
  if (result.canceled) throw new Error('操作已取消')
  if (result.code !== 0) {
    throw new Error(tailLines(result.stderr || result.stdout, 8) || '无法开启无线连接')
  }

  const verify = await runBackend(['lockdown', 'wifi-connections', '--udid', udid], {
    timeoutMs: 30_000,
    signal: job.signal,
    onLine: (line, stream) => job.log(line, stream)
  })
  if (verify.code === 0) {
    const text = verify.stdout.trim()
    job.log(`无线连接状态：${text}`, 'system')
    try {
      const parsed = JSON.parse(text) as { EnableWifiConnections?: boolean }
      if (parsed.EnableWifiConnections === false) {
        throw new Error('设备返回的无线连接状态仍为关闭，请重试。')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('仍为关闭')) throw err
      // Non-JSON output is fine; the set command already succeeded.
    }
  }
  job.log('无线设置已更新。设备可能会短暂离线，请拔掉数据线后等待几秒再刷新设备列表。', 'system')
  log('wifi connections enabled', { udid })
}

export async function exportPairRecord(udid: string, destination: string, job?: Job): Promise<void> {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const result = await runBackend(['lockdown', 'save-pair-record', destination, '--udid', udid], {
    timeoutMs: 60_000,
    signal: job?.signal,
    onLine: (line, stream) => job?.log(line, stream)
  })
  if (result.code !== 0 || !fs.existsSync(destination)) {
    throw new Error(tailLines(result.stderr || result.stdout, 6) || '导出配对文件失败')
  }
}

interface InstallAttempt {
  label: string
  flags: string[]
}

function installAttempts(connection: DeviceConnection, ipaPath: string, udid: string): InstallAttempt[] {
  const base = ['apps', 'install', ipaPath, '--udid', udid]
  const attempts: InstallAttempt[] = []

  if (connection === 'Network') {
    attempts.push({ label: '默认无线通道', flags: base })
    attempts.push({ label: 'Wi-Fi 直连 (mobdev2)', flags: [...base, '--mobdev2'] })
    if (process.platform === 'darwin') {
      attempts.push({ label: 'macOS 原生无线隧道', flags: [...base, '--native'] })
    }
    attempts.push({ label: 'Wi-Fi 流式安装', flags: [...base, '--mobdev2', '--streaming'] })
  } else {
    attempts.push({ label: 'USB 安装', flags: base })
    attempts.push({ label: 'USB 流式安装', flags: [...base, '--streaming'] })
    if (process.platform === 'darwin') {
      attempts.push({ label: 'macOS 原生隧道', flags: [...base, '--native'] })
    }
  }
  return attempts
}

export async function installPackage(
  ipaPath: string,
  device: { udid: string; connection: DeviceConnection; productVersion?: string },
  job: Job
): Promise<string> {
  if (!fs.existsSync(ipaPath)) {
    throw new Error(`IPA 文件不存在：${ipaPath}`)
  }

  const attempts = installAttempts(device.connection, ipaPath, device.udid)
  let lastError = ''

  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index]
    if (job.signal.aborted) throw new Error('安装已取消')
    job.log(
      `第 ${index + 1}/${attempts.length} 次尝试：${attempt.label}${
        device.productVersion ? `（iOS ${device.productVersion}）` : ''
      }`,
      'system'
    )
    job.stage('installing')
    job.setTransport(attempt.label)

    const result = await runBackend(attempt.flags, {
      timeoutMs: 20 * 60_000,
      signal: job.signal,
      onLine: (line, stream) => job.log(line, stream)
    })

    if (result.canceled) throw new Error('安装已取消')
    if (result.code === 0) {
      job.log(`安装成功：${attempt.label}`, 'system')
      return attempt.label
    }

    lastError = tailLines(result.stderr || result.stdout, 10)
    if (result.timedOut) {
      lastError = `安装超时（${attempt.label}）`
    }
    job.log(`尝试失败：${attempt.label}${lastError ? `\n${lastError}` : ''}`, 'stderr')
  }

  throw new Error(
    `安装失败${lastError ? `：${lastError}` : ''}\n提示：iOS 17+ 无线安装需要设备与本机在同一 Wi-Fi，且已通过 USB 配对并开启“无线连接”；必要时请重新插入 USB。`
  )
}

export function deviceHomeDir(): string {
  return path.join(os.homedir(), '.pymobiledevice3')
}

export function tempPairFile(udid: string): string {
  return path.join(tempRootDir(), `pair-${udid.replace(/[^a-zA-Z0-9-]/g, '_')}.plist`)
}
