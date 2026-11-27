import React from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { useStudio } from '../state/StudioContext'

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info
} as const

export function Toasts(): React.JSX.Element {
  const { toasts, dismissToast } = useStudio()
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind]
        return (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <Icon size={19} className="toast-icon" />
            <div className="toast-copy">
              <div className="toast-title">{toast.title}</div>
              {toast.message ? <div className="toast-message">{toast.message}</div> : null}
            </div>
            <button className="icon-btn icon-btn-sm" onClick={() => dismissToast(toast.id)} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
