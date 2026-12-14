import { describe, expect, it } from 'vitest'
import type { JobLogLine } from '@shared/types'
import { MAX_VISIBLE_LOG_LINES, appendLogLines, limitLogLines } from './job-log'

function line(index: number): JobLogLine {
  return { jobId: 'job-1', line: `line ${index}`, stream: 'stdout' }
}

describe('job log windowing', () => {
  it('keeps only the newest lines and drops the oldest', () => {
    const lines = Array.from({ length: MAX_VISIBLE_LOG_LINES + 25 }, (_, index) => line(index))
    const kept = limitLogLines(lines)
    expect(kept).toHaveLength(MAX_VISIBLE_LOG_LINES)
    expect(kept[0].line).toBe('line 25')
    expect(kept[kept.length - 1].line).toBe(`line ${MAX_VISIBLE_LOG_LINES + 24}`)
  })

  it('appends batches and trims to the visible limit', () => {
    const batch = Array.from({ length: 200 }, (_, index) => line(index))
    const kept = appendLogLines([], batch)
    expect(kept).toHaveLength(200)

    const grown = appendLogLines(kept, Array.from({ length: 1400 }, (_, index) => line(200 + index)))
    expect(grown).toHaveLength(MAX_VISIBLE_LOG_LINES)
    expect(grown[grown.length - 1].line).toBe('line 1599')
  })

  it('does not allocate or shorten an empty batch', () => {
    const current = [line(0)]
    expect(appendLogLines(current, [])).toBe(current)
    expect(limitLogLines(current)).toBe(current)
  })
})
