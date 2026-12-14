import type {
  AppMeta,
  EnvStatus,
  IosDevice,
  JobLogLine,
  JobState,
  PairingRecordFile,
  StudioSettings
} from '@shared/types'

const UDID_PATTERN =
  /\b(?:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9A-Fa-f]{40})\b/g
const HOME_PATTERN = /\/Users\/[^/\s:]+/g
const LINUX_HOME_PATTERN = /\/home\/[^/\s:]+/g
const PEM_PATTERN =
  /-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g

function redactUdid(value: string): string {
  const compact = value.replace(/[^0-9A-Za-z]/g, '')
  if (compact.length < 12) return '***'
  return `${compact.slice(0, 8)}…${compact.slice(-4)}`
}

/** Removes secrets, full device identifiers and personal paths from diagnostics. */
export function redactDiagnostics(text: string): string {
  return text
    .replace(PEM_PATTERN, '[已移除私钥内容]')
    .replace(UDID_PATTERN, (value) => redactUdid(value))
    .replace(HOME_PATTERN, '~')
    .replace(LINUX_HOME_PATTERN, '~')
    .replace(/(--password[=\s]+)(\S+)/gi, '$1***')
    .replace(/(\s-p\s+)(\S+)/g, '$1***')
    .replace(/(\bpassword\s*[=:]\s*)(\S+)/gi, '$1***')
    .replace(/("password"\s*:\s*")([^"]+)(")/gi, '$1***$3')
    .replace(/(\bp12Password\s*[=:]\s*)(\S+)/gi, '$1***')
}

export interface DiagnosticsInput {
  meta: AppMeta | null
  env: EnvStatus | null
  settings: StudioSettings | null
  devices: IosDevice[]
  pairing: PairingRecordFile[]
  job: JobState | null
  logs: JobLogLine[]
  generatedAt?: Date
}

export function buildDiagnostics(input: DiagnosticsInput): string {
  const now = input.generatedAt ?? new Date()
  const lines: string[] = [
    'ZSign Studio 诊断信息',
    `生成时间: ${now.toLocaleString('zh-CN')}`,
    `应用版本: ${input.meta?.version ?? '未知'}`,
    `平台: ${input.meta?.platform ?? input.env?.platform ?? '未知'} ${
      input.meta?.arch ?? input.env?.arch ?? ''
    }`,
    `运行方式: ${input.meta ? (input.meta.isPackaged ? '安装包' : '开发模式') : '未知'}`,
    ''
  ]

  if (input.env) {
    lines.push('环境检查:')
    lines.push(`- 数据目录: ${input.env.dataDir}`)
    lines.push(`- 配对目录: ${input.env.pairingHome}`)
    for (const item of input.env.items) {
      lines.push(`- ${item.label}: ${item.ok ? '正常' : '不可用'} · ${item.detail}`)
      if (item.hint) lines.push(`  提示: ${item.hint}`)
    }
    lines.push('')
  }

  if (input.settings) {
    lines.push('设置:')
    lines.push(`- 主题: ${input.settings.theme}`)
    lines.push(`- 输出目录: ${input.settings.outputDir || '默认'}`)
    lines.push(`- 签名后自动安装: ${input.settings.autoInstallAfterSign ? '是' : '否'}`)
    lines.push(`- 完成后显示输出文件: ${input.settings.openOutputAfterSign ? '是' : '否'}`)
    lines.push('')
  }

  lines.push(`设备: ${input.devices.length} 台`)
  for (const device of input.devices) {
    const channels =
      device.channels && device.channels.length > 0
        ? device.channels.join('+')
        : device.connection
    lines.push(
      `- ${device.modelName || 'iOS 设备'} · iOS ${device.productVersion || '未知'} · ${channels} · ${redactUdid(device.udid)}`
    )
  }
  lines.push('')

  lines.push(
    `配对记录: ${input.pairing.length} 条（本机 ${input.pairing.filter((item) => item.kind === 'classic').length} · iOS 26 ${input.pairing.filter((item) => item.kind === 'remote').length}）`
  )
  lines.push('')

  if (input.job) {
    lines.push('最近任务:')
    lines.push(
      `- 类型: ${input.job.kind} · 状态: ${input.job.status} · 阶段: ${input.job.stage}`
    )
    if (input.job.error) lines.push(`- 错误: ${input.job.error}`)
    const attempts = input.job.result?.installed?.attempts ?? []
    for (const attempt of attempts) {
      lines.push(
        `- 通道 ${attempt.label}: ${attempt.ok ? '成功' : '失败'}${
          attempt.summary ? ` · ${attempt.summary}` : ''
        }`
      )
    }
    lines.push('')
  }

  lines.push(`运行日志（最近 ${Math.min(input.logs.length, 300)} 行，共 ${input.logs.length} 行）:`)
  for (const line of input.logs.slice(-300)) {
    lines.push(`[${line.stream}] ${line.line}`)
  }

  return redactDiagnostics(lines.join('\n'))
}
