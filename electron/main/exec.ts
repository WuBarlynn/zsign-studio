import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { isWindows } from './paths'

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '')
}

export interface RunOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  signal?: AbortSignal
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void
  maxTailBytes?: number
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
  canceled: boolean
}

export class CommandError extends Error {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean

  constructor(message: string, result: RunResult) {
    super(message)
    this.name = 'CommandError'
    this.code = result.code
    this.stdout = result.stdout
    this.stderr = result.stderr
    this.timedOut = result.timedOut
  }
}

export function killProcessTree(child: ChildProcessWithoutNullStreams): void {
  if (child.killed || child.exitCode !== null) {
    return
  }
  if (isWindows && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    return
  }
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGKILL')
    }
  }, 2500)
  timer.unref()
}

interface TailBuffer {
  text: string
  add: (chunk: string) => void
}

function tailBuffer(maxBytes: number): TailBuffer {
  let text = ''
  return {
    get text() {
      return text
    },
    add(chunk: string) {
      text += chunk
      if (text.length > maxBytes) {
        text = text.slice(text.length - maxBytes)
      }
    }
  }
}

export function runCommand(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxTailBytes = options.maxTailBytes ?? 512 * 1024

  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        windowsHide: true,
        env: {
          ...process.env,
          NO_COLOR: '1',
          CLICOLOR: '0',
          PYTHONUNBUFFERED: '1',
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          ...options.env
        }
      })
    } catch (err) {
      reject(err)
      return
    }

    const stdout = tailBuffer(maxTailBytes)
    const stderr = tailBuffer(maxTailBytes)
    let timedOut = false
    let canceled = false
    let settled = false
    let stdoutPartial = ''
    let stderrPartial = ''

    const finish = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        stdout: stdout.text,
        stderr: stderr.text,
        timedOut,
        canceled
      })
    }

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', onAbort)
      reject(err)
    }

    const timeout = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
      setTimeout(() => finish(-1), 3000)
    }, timeoutMs)
    timeout.unref()

    const onAbort = (): void => {
      canceled = true
      killProcessTree(child)
      setTimeout(() => finish(-1), 3000)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const wireStream = (stream: 'stdout' | 'stderr'): void => {
      const source = stream === 'stdout' ? child.stdout : child.stderr
      const sink = stream === 'stdout' ? stdout : stderr
      source.setEncoding('utf8')
      source.on('data', (chunk: string) => {
        sink.add(chunk)
        if (!options.onLine) return
        const combined = (stream === 'stdout' ? stdoutPartial : stderrPartial) + chunk
        const parts = combined.split(/\r?\n/)
        const remainder = parts.pop() ?? ''
        if (stream === 'stdout') stdoutPartial = remainder
        else stderrPartial = remainder
        for (const raw of parts) {
          const line = stripAnsi(raw).replace(/\r/g, '')
          if (line.length > 0) options.onLine(line, stream)
        }
      })
    }

    wireStream('stdout')
    wireStream('stderr')

    child.on('error', (err) => {
      fail(err)
    })
    child.on('close', (code) => {
      const flushRemainder = (text: string, stream: 'stdout' | 'stderr'): void => {
        const line = stripAnsi(text).replace(/\r/g, '')
        if (line.length > 0) options.onLine?.(line, stream)
      }
      flushRemainder(stdoutPartial, 'stdout')
      flushRemainder(stderrPartial, 'stderr')
      finish(code ?? -1)
    })
  })
}

export function tailLines(text: string, count = 12): string {
  const lines = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.slice(-count).join('\n')
}

export function friendlySpawnError(command: string, err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return `找不到可执行文件：${command}`
    }
    if (code === 'EACCES') {
      return `没有执行权限：${command}`
    }
  }
  return err instanceof Error ? err.message : String(err)
}
