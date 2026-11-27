import fs from 'node:fs'
import type { EnvCheckItem, EnvStatus } from '../../shared/types'
import { dataDir, logFile, pairingHomeDir } from './paths'
import { backendExists, backendPath, getBackendVersion, runBackend } from './backend'
import { getZsignVersion, zsignExists, zsignPath } from './zsign'
import { tailLines } from './exec'

async function checkZsign(): Promise<EnvCheckItem> {
  const file = zsignPath()
  if (!zsignExists()) {
    return {
      key: 'zsign',
      label: 'zsign 签名引擎',
      ok: false,
      detail: file,
      hint: '应用资源不完整：请重新安装，或在设置中指定 zsign 可执行文件路径。'
    }
  }
  try {
    const version = await getZsignVersion()
    return { key: 'zsign', label: 'zsign 签名引擎', ok: true, detail: `v${version}` }
  } catch (err) {
    return {
      key: 'zsign',
      label: 'zsign 签名引擎',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      hint: '无法执行 zsign。macOS 上可检查文件权限，Windows 上请确认未被杀毒软件拦截。'
    }
  }
}

async function checkBackend(): Promise<EnvCheckItem> {
  const file = backendPath()
  if (!backendExists()) {
    return {
      key: 'backend',
      label: 'pymobiledevice3 设备后端',
      ok: false,
      detail: file,
      hint: '应用资源不完整：请重新安装，或在设置中指定 pymobiledevice3 可执行文件路径。'
    }
  }
  try {
    const version = await getBackendVersion()
    return { key: 'backend', label: 'pymobiledevice3 设备后端', ok: true, detail: `v${version}` }
  } catch (err) {
    return {
      key: 'backend',
      label: 'pymobiledevice3 设备后端',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      hint: '后端无法启动。请确认安装目录没有被移动，并检查系统安全软件是否拦截。'
    }
  }
}

async function checkUsbmux(): Promise<EnvCheckItem> {
  try {
    const result = await runBackend(['usbmux', 'list', '--simple'], { timeoutMs: 20_000 })
    if (result.code !== 0) {
      throw new Error(tailLines(result.stderr || result.stdout, 4) || 'usbmuxd 不可用')
    }
    let count = 0
    try {
      const parsed = JSON.parse(result.stdout.trim() || '[]')
      if (Array.isArray(parsed)) count = parsed.length
    } catch {
      // keep zero
    }
    return {
      key: 'usbmux',
      label: 'USB / Wi-Fi 设备通道',
      ok: true,
      detail: count > 0 ? `已发现 ${count} 台设备` : 'usbmuxd 运行正常，暂未连接设备',
      hint:
        count > 0
          ? undefined
          : process.platform === 'win32'
            ? 'Windows 需要安装 Apple Devices（Microsoft Store）或 iTunes 来提供驱动与 usbmuxd 服务。'
            : process.platform === 'linux'
              ? 'Linux 需要安装 usbmuxd；多数发行版可用 sudo apt install usbmuxd。'
              : '请用数据线连接设备并解锁，或确认设备与电脑在同一 Wi-Fi。'
    }
  } catch (err) {
    const hint =
      process.platform === 'win32'
        ? '请安装 Apple Devices（Microsoft Store）或 iTunes，并确保 Apple Mobile Device Service 正在运行。'
        : process.platform === 'linux'
          ? '请安装 usbmuxd 并启动服务：sudo apt install usbmuxd'
          : 'macOS 自带 usbmuxd。若仍不可用，请尝试重新插拔数据线或重启。'
    return {
      key: 'usbmux',
      label: 'USB / Wi-Fi 设备通道',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      hint
    }
  }
}

export async function checkEnvironment(): Promise<EnvStatus> {
  const [zsign, backend, usbmux] = await Promise.all([checkZsign(), checkBackend(), checkUsbmux()])
  return {
    platform: process.platform,
    arch: process.arch,
    dataDir: dataDir(),
    pairingHome: pairingHomeDir(),
    logFile: logFile(),
    items: [zsign, backend, usbmux]
  }
}

export function describeResourcePresence(): boolean {
  try {
    return fs.existsSync(backendPath()) && fs.existsSync(zsignPath())
  } catch {
    return false
  }
}
