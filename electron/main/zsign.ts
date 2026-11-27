import fs from 'node:fs'
import path from 'node:path'
import type { SignOptions, SignResult } from '../../shared/types'
import { getSettings } from './settings'
import { bundledZsignPath, tempRootDir } from './paths'
import { getSigningMaterial } from './certs'
import { runCommand, tailLines } from './exec'
import type { Job } from './jobs'
import { log } from './log'

export function zsignPath(): string {
  const override = getSettings().zsignPath?.trim()
  return override || bundledZsignPath()
}

export function zsignExists(): boolean {
  try {
    return fs.statSync(zsignPath()).isFile()
  } catch {
    return false
  }
}

export async function getZsignVersion(): Promise<string> {
  const result = await runCommand(zsignPath(), ['-v'], { timeoutMs: 20_000 })
  if (result.code !== 0) {
    throw new Error(tailLines(result.stderr || result.stdout, 4) || 'zsign 无法启动')
  }
  const match = /version:\s*([^\s]+)/i.exec(result.stdout)
  return match ? match[1] : result.stdout.trim().split(/\r?\n/).pop() || 'unknown'
}

function ensureOutputDir(outputPath: string): void {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
}

export async function signIpa(options: SignOptions, job: Job): Promise<SignResult> {
  const started = Date.now()
  const binary = zsignPath()
  if (!fs.existsSync(binary)) {
    throw new Error(`未找到 zsign 可执行文件：${binary}。请重新安装应用，或在设置中指定 zsign 路径。`)
  }
  if (!fs.existsSync(options.ipaPath)) {
    throw new Error('IPA 文件不存在')
  }
  if (!options.outputPath.toLowerCase().endsWith('.ipa')) {
    throw new Error('输出文件必须以 .ipa 结尾')
  }
  if (path.resolve(options.outputPath) === path.resolve(options.ipaPath)) {
    throw new Error('输出文件不能覆盖原始 IPA，请选择新的文件名')
  }
  ensureOutputDir(options.outputPath)

  const tempDir = path.join(tempRootDir(), `sign-${job.id}`)
  fs.mkdirSync(tempDir, { recursive: true })

  const args: string[] = []
  if (options.adhoc) {
    args.push('-a')
  } else {
    if (!options.certId) {
      throw new Error('请选择签名证书，或切换到 Ad-hoc 模式')
    }
    const { asset, password } = getSigningMaterial(options.certId, options.password)
    args.push('-k', asset.p12Path, '-m', asset.profilePath)
    if (password) {
      args.push('-p', password)
    }
  }

  if (options.bundleId?.trim()) args.push('-b', options.bundleId.trim())
  if (options.bundleName?.trim()) args.push('-n', options.bundleName.trim())
  if (options.bundleVersion?.trim()) args.push('-r', options.bundleVersion.trim())
  if (options.zipLevel >= 0 && options.zipLevel <= 9) args.push('-z', String(options.zipLevel))
  if (options.enableDocuments) args.push('-S')
  if (options.removeExtensions) args.push('-E')
  if (options.removeWatch) args.push('-W')
  if (options.removeUISupportedDevices) args.push('-U')
  if (options.force) args.push('-f')
  if (options.weakInject) args.push('-w')
  if (options.injectExtensions) args.push('-P')
  for (const dylib of options.dylibs) {
    if (!fs.existsSync(dylib)) {
      throw new Error(`注入的 dylib 不存在：${dylib}`)
    }
    args.push('-l', dylib)
  }

  args.push('-t', tempDir)
  args.push('-o', options.outputPath)
  args.push(options.ipaPath)

  job.stage('signing')
  job.log(`$ zsign ${args.map((part) => (part.includes(' ') ? `"${part}"` : part)).join(' ')}`, 'system')

  try {
    const result = await runCommand(binary, args, {
      timeoutMs: 30 * 60_000,
      signal: job.signal,
      onLine: (line, stream) => {
        job.log(line, stream)
        if (/>>>\s*Unzip:/i.test(line)) job.stage('preparing')
        else if (/>>>\s*Signing:/i.test(line)) job.stage('signing')
        else if (/>>>\s*Archiving:/i.test(line)) job.stage('packaging')
      }
    })

    if (result.canceled) {
      throw new Error('签名已取消')
    }
    if (result.timedOut) {
      throw new Error('签名超时')
    }
    if (result.code !== 0) {
      throw new Error(tailLines(result.stderr || result.stdout, 10) || 'zsign 签名失败')
    }
    if (!fs.existsSync(options.outputPath)) {
      throw new Error('zsign 未生成输出文件')
    }
    const stat = fs.statSync(options.outputPath)
    if (stat.size === 0) {
      throw new Error('zsign 生成了空文件，签名可能失败')
    }

    log('sign completed', {
      input: options.ipaPath,
      output: options.outputPath,
      size: stat.size
    })
    return {
      outputPath: options.outputPath,
      outputSize: stat.size,
      durationMs: Date.now() - started
    }
  } finally {
    if (!options.keepTemp) {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
