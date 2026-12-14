import type { JobLogLine } from '@shared/types'

/** The renderer keeps fewer lines than the backend buffer to bound DOM work. */
export const MAX_VISIBLE_LOG_LINES = 1500

export function appendLogLines(
  current: JobLogLine[],
  incoming: JobLogLine[],
  max = MAX_VISIBLE_LOG_LINES
): JobLogLine[] {
  if (incoming.length === 0) return current
  const next = current.concat(incoming)
  return next.length > max ? next.slice(-max) : next
}

export function limitLogLines(
  lines: JobLogLine[],
  max = MAX_VISIBLE_LOG_LINES
): JobLogLine[] {
  return lines.length > max ? lines.slice(-max) : lines
}
