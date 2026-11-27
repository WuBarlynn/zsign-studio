import React, { useRef, useState } from 'react'
import { UploadCloud } from 'lucide-react'

export function DropZone({
  accept,
  onPaths,
  children,
  className = '',
  onClick,
  disabled = false
}: {
  accept: string[]
  onPaths: (paths: string[]) => void
  children?: React.ReactNode
  className?: string
  onClick?: () => void
  disabled?: boolean
}): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)

  const acceptsFile = (file: File): boolean => {
    const lower = file.name.toLowerCase()
    return accept.some((ext) => lower.endsWith(`.${ext.toLowerCase()}`))
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    depth.current = 0
    setDragging(false)
    if (disabled) return
    const files = Array.from(event.dataTransfer.files).filter(acceptsFile)
    if (files.length === 0) return
    const paths = files
      .map((file) => {
        try {
          return window.studio.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter(Boolean)
    if (paths.length > 0) onPaths(paths)
  }

  return (
    <div
      className={[
        'dropzone',
        dragging ? 'dropzone-active' : '',
        disabled ? 'dropzone-disabled' : '',
        onClick ? 'dropzone-clickable' : '',
        className
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={disabled ? undefined : onClick}
      onDragEnter={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (disabled) return
        depth.current += 1
        setDragging(true)
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        event.preventDefault()
        event.stopPropagation()
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setDragging(false)
      }}
      onDrop={handleDrop}
    >
      {children ?? (
        <div className="dropzone-default">
          <div className="dropzone-icon">
            <UploadCloud size={26} />
          </div>
          <div className="dropzone-title">拖入文件</div>
          <div className="dropzone-sub">支持 {accept.map((ext) => `.${ext}`).join(' / ')}</div>
        </div>
      )}
    </div>
  )
}
