import fs from 'node:fs'
import { logFile } from './paths'

const MAX_LOG_SIZE = 2 * 1024 * 1024

function rotateIfNeeded(): void {
  try {
    const stat = fs.statSync(logFile())
    if (stat.size > MAX_LOG_SIZE) {
      fs.renameSync(logFile(), `${logFile()}.1`)
    }
  } catch {
    // no log yet
  }
}

function formatValue(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`
  }
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function log(...args: unknown[]): void {
  const line = args.map(formatValue).join(' ')
  const text = `[${new Date().toISOString()}] ${line}\n`
  if (process.env.ZSIGN_STUDIO_DEBUG) {
    process.stdout.write(text)
  }
  try {
    rotateIfNeeded()
    fs.appendFileSync(logFile(), text)
  } catch {
    // logging must never break the app
  }
}

export function error(...args: unknown[]): void {
  log('[error]', ...args)
}
