import React, { useState } from 'react'
import { Check, Copy } from 'lucide-react'

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    document.body.removeChild(area)
  }
}

export function CopyButton({
  value,
  label,
  className = ''
}: {
  value: string
  label?: string
  className?: string
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className={`copy-btn ${className}`.trim()}
      onClick={async (event) => {
        event.stopPropagation()
        await copyText(value)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1600)
      }}
      title="复制"
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {label ? <span>{copied ? '已复制' : label}</span> : null}
    </button>
  )
}
