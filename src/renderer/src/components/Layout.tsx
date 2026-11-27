import React, { useEffect, useState } from 'react'
import { Maximize2, Minimize2, Minus, X } from 'lucide-react'
import type { Route } from '../state/StudioContext'
import { useStudio } from '../state/StudioContext'
import { LogoMark, Spinner } from './ui'

const NAV: Array<{ route: Route; label: string }> = [
  { route: 'sign', label: '签名' },
  { route: 'devices', label: '设备' },
  { route: 'certs', label: '证书' },
  { route: 'pairing', label: '配对文件' },
  { route: 'settings', label: '设置' }
]

export function TitleBar(): React.JSX.Element {
  const { meta, route, setRoute, env } = useStudio()
  const isMac = meta?.platform === 'darwin'
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!window.studio) return
    void window.studio.app.windowState().then((state) => setMaximized(state.maximized))
    return window.studio.app.onWindowState((state) => setMaximized(state.maximized))
  }, [])

  const envOk = env?.items.every((item) => item.ok)

  return (
    <header className={isMac ? 'titlebar titlebar-mac' : 'titlebar'}>
      <div
        className="titlebar-drag"
        onDoubleClick={
          isMac
            ? undefined
            : (event) => {
                if ((event.target as HTMLElement).closest('button')) return
                void window.studio.app.toggleMaximize()
              }
        }
      >
        <div className="topbar-brand">
          <LogoMark size={20} />
          <span className="topbar-name">ZSign Studio</span>
        </div>

        <span className="topbar-divider" />

        <nav className="topnav" aria-label="主导航">
          {NAV.map((item) => (
            <button
              key={item.route}
              className={route === item.route ? 'topnav-item topnav-item-active' : 'topnav-item'}
              onClick={() => setRoute(item.route)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          <button
            className="env-pill"
            onClick={() => setRoute('settings')}
            title="查看环境诊断"
          >
            {env ? (
              <span className={envOk ? 'status-dot status-dot-ok' : 'status-dot status-dot-warn'} />
            ) : (
              <Spinner small />
            )}
            <span>{env ? (envOk ? '环境就绪' : '环境待检查') : '检测中'}</span>
          </button>
        </div>
      </div>

      {!isMac ? (
        <div className="window-controls">
          <button
            className="window-btn"
            aria-label="最小化"
            onClick={() => void window.studio.app.minimize()}
          >
            <Minus size={14} />
          </button>
          <button
            className="window-btn"
            aria-label={maximized ? '还原' : '最大化'}
            onClick={() => void window.studio.app.toggleMaximize()}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            className="window-btn window-btn-close"
            aria-label="关闭"
            onClick={() => void window.studio.app.close()}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
    </header>
  )
}

export function PageHeader({
  title,
  description,
  actions,
  kicker
}: {
  title: string
  description?: string
  actions?: React.ReactNode
  kicker?: string
}): React.JSX.Element {
  return (
    <div className="page-header">
      <div>
        {kicker ? <div className="page-kicker">{kicker}</div> : null}
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  )
}
