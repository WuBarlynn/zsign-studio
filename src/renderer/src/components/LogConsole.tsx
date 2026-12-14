import React, { useEffect, useRef, useState } from 'react'
import { Check, Copy, Terminal, X } from 'lucide-react'
import type { JobLogLine } from '@shared/types'

export function LogConsole({
  lines,
  maxHeight = 220,
  title = '运行日志'
}: {
  lines: JobLogLine[]
  maxHeight?: number
  title?: string
}): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')

  useEffect(() => {
    if (!pinned) return
    const box = boxRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [lines, pinned])

  const copyAll = async (): Promise<void> => {
    const text = lines.map((line) => line.line).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopyState('ok')
    } catch {
      setCopyState('fail')
    }
    window.setTimeout(() => setCopyState('idle'), 1800)
  }

  return (
    <div className="log-console">
      <div className="log-head">
        <span className="log-title">
          <Terminal size={14} />
          {title}
          <span className="log-count">{lines.length}</span>
        </span>
        <button className="log-copy" onClick={() => void copyAll()} disabled={lines.length === 0}>
          {copyState === 'ok' ? (
            <Check size={13} />
          ) : copyState === 'fail' ? (
            <X size={13} />
          ) : (
            <Copy size={13} />
          )}
          {copyState === 'ok' ? '已复制' : copyState === 'fail' ? '复制失败' : '复制'}
        </button>
      </div>
      <div
        className="log-body"
        style={{ maxHeight }}
        ref={boxRef}
        onScroll={(event) => {
          const element = event.currentTarget
          setPinned(element.scrollHeight - element.scrollTop - element.clientHeight < 28)
        }}
      >
        {lines.length === 0 ? (
          <div className="log-empty">等待任务输出…</div>
        ) : (
          lines.map((line, index) => (
            <div
              key={`${index}-${line.line.slice(0, 12)}`}
              className={
                line.stream === 'stderr'
                  ? 'log-line log-line-error'
                  : line.stream === 'system'
                    ? 'log-line log-line-system'
                    : 'log-line'
              }
            >
              {line.line}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
