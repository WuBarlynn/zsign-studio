import React, { useEffect, useRef, useState } from 'react'
import { FileUp, UploadCloud } from 'lucide-react'
import { StudioProvider, useStudio } from './state/StudioContext'
import { TitleBar } from './components/Layout'
import { Toasts } from './components/Toasts'
import { LogoMark, Spinner } from './components/ui'
import { SignPage } from './pages/SignPage'
import { DevicesPage } from './pages/DevicesPage'
import { CertificatesPage } from './pages/CertificatesPage'
import { PairingPage } from './pages/PairingPage'
import { SettingsPage } from './pages/SettingsPage'

function Shell(): React.JSX.Element {
  const {
    route,
    setRoute,
    settings,
    loading,
    openIpa,
    setCertImportSeed,
    refreshPairing,
    pushToast
  } = useStudio()
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [dragActive, setDragActive] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => setSystemDark(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const resolvedTheme = settings?.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings?.theme ?? 'dark'

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])

  const handleDroppedPaths = React.useCallback(
    (paths: string[]): void => {
      if (paths.length === 0) return

      const ipa = paths.find((path) => path.toLowerCase().endsWith('.ipa'))
      if (ipa) {
        void openIpa(ipa)
        return
      }

      const p12 = paths.find((path) => /\.(p12|pfx)$/i.test(path))
      const profile = paths.find((path) => path.toLowerCase().endsWith('.mobileprovision'))
      if (p12 || profile) {
        setCertImportSeed({ p12Path: p12, profilePath: profile })
        setRoute('certs')
        return
      }

      const plists = paths.filter((path) => path.toLowerCase().endsWith('.plist'))
      if (plists.length > 0) {
        void (async () => {
          for (const path of plists) {
            try {
              const record = await window.studio.pairing.importFile(path)
              pushToast('success', '配对文件已导入', record.udid)
            } catch (err) {
              pushToast('error', '导入配对文件失败', err instanceof Error ? err.message : String(err))
            }
          }
          await refreshPairing()
          setRoute('pairing')
        })()
        return
      }

      pushToast('warning', '不支持的文件类型', '支持 IPA、p12、mobileprovision 与 plist')
    },
    [openIpa, pushToast, refreshPairing, setCertImportSeed, setRoute]
  )

  useEffect(() => {
    const hasFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')

    const onDragEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
      setDragActive(true)
    }
    const onDragOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragActive(false)
    }
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setDragActive(false)

      const paths = Array.from(event.dataTransfer?.files ?? [])
        .map((file) => {
          try {
            return window.studio.getPathForFile(file)
          } catch {
            return ''
          }
        })
        .filter(Boolean)
      handleDroppedPaths(paths)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [handleDroppedPaths])

  useEffect(() => {
    const onPaths = (event: Event): void => {
      const paths = (event as CustomEvent<string[]>).detail
      if (Array.isArray(paths)) handleDroppedPaths(paths)
    }
    const onDragState = (event: Event): void => {
      setDragActive(Boolean((event as CustomEvent<boolean>).detail))
    }
    window.addEventListener('studio:paths-dropped', onPaths)
    window.addEventListener('studio:drag-state', onDragState)
    return () => {
      window.removeEventListener('studio:paths-dropped', onPaths)
      window.removeEventListener('studio:drag-state', onDragState)
    }
  }, [handleDroppedPaths])

  if (loading.boot) {
    return (
      <div className="boot-screen">
        <div className="boot-logo">
          <LogoMark size={58} />
        </div>
        <div className="boot-title">ZSign Studio</div>
        <div className="boot-sub">
          <Spinner small />
          正在准备签名工作台…
        </div>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <TitleBar />
      <main className="main">
        <div className="main-scroll">
          {route === 'sign' ? <SignPage /> : null}
          {route === 'devices' ? <DevicesPage /> : null}
          {route === 'certs' ? <CertificatesPage /> : null}
          {route === 'pairing' ? <PairingPage /> : null}
          {route === 'settings' ? <SettingsPage /> : null}
        </div>
      </main>
      <Toasts />
      {dragActive ? (
        <div className="drop-overlay">
          <div className="drop-overlay-card">
            <div className="drop-overlay-icon">
              <UploadCloud size={36} />
            </div>
            <h2>松开以导入文件</h2>
            <p>IPA · p12 · mobileprovision · plist</p>
            <div className="drop-overlay-types">
              <span>
                <FileUp size={14} /> IPA 将载入签名页
              </span>
              <span>证书将打开导入面板</span>
              <span>配对文件将保存到配对库</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function App(): React.JSX.Element {
  return (
    <StudioProvider>
      <Shell />
    </StudioProvider>
  )
}
