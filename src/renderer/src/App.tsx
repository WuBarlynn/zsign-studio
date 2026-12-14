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
import { classifyDroppedPaths, deliverDroppedPaths } from './lib/drop-router'
import { isJobBusy } from './lib/job-status'

function Shell(): React.JSX.Element {
  const {
    route,
    setRoute,
    settings,
    loading,
    openIpa,
    setCertImportSeed,
    refreshPairing,
    activeJob,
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

  const handleIncomingPaths = React.useCallback(
    (paths: string[]): void => {
      if (paths.length === 0) return
      // Dialogs register here while open and consume their own drops once.
      if (deliverDroppedPaths(paths)) return

      const groups = classifyDroppedPaths(paths)
      const notes: string[] = []
      const busy = isJobBusy(activeJob?.status)

      if (groups.ipa.length > 0) {
        if (busy) {
          pushToast('warning', '任务进行中', '当前任务结束或取消前不能切换 IPA')
          notes.push('任务进行中，未切换 IPA')
        } else {
          void openIpa(groups.ipa[0])
          if (groups.ipa.length > 1) {
            notes.push(`${groups.ipa.length - 1} 个其他 IPA 未载入`)
          }
        }
      }

      if (groups.cert.length > 0 || groups.profile.length > 0) {
        setCertImportSeed({ p12Path: groups.cert[0], profilePath: groups.profile[0] })
        notes.push(
          groups.ipa.length > 0 ? '证书材料已准备，可在证书页导入' : '证书材料已填入导入面板'
        )
        const extras =
          Math.max(0, groups.cert.length - 1) + Math.max(0, groups.profile.length - 1)
        if (extras > 0) notes.push(`${extras} 个多余证书材料未使用`)
        if (groups.ipa.length === 0 && groups.pairing.length === 0) setRoute('certs')
      }

      if (groups.pairing.length > 0) {
        void (async () => {
          for (const path of groups.pairing) {
            try {
              const record = await window.studio.pairing.importFile(path)
              pushToast('success', '配对文件已导入', record.udid)
            } catch (err) {
              pushToast('error', '导入配对文件失败', err instanceof Error ? err.message : String(err))
            }
          }
          await refreshPairing()
        })()
        if (groups.ipa.length === 0 && groups.cert.length === 0 && groups.profile.length === 0) {
          setRoute('pairing')
        }
      }

      const recognized =
        groups.ipa.length + groups.cert.length + groups.profile.length + groups.pairing.length
      if (recognized === 0) {
        pushToast('warning', '不支持的文件类型', '支持 IPA、p12、mobileprovision 与 plist')
        return
      }
      if (groups.unknown.length > 0) {
        notes.push(`${groups.unknown.length} 个文件无法识别`)
      }
      if (notes.length > 0) pushToast('info', '文件处理说明', notes.join('；'))
    },
    [activeJob, openIpa, pushToast, refreshPairing, setCertImportSeed, setRoute]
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
      handleIncomingPaths(paths)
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
  }, [handleIncomingPaths])

  useEffect(() => {
    const onPaths = (event: Event): void => {
      const paths = (event as CustomEvent<string[]>).detail
      if (Array.isArray(paths)) handleIncomingPaths(paths)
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
  }, [handleIncomingPaths])

  useEffect(() => {
    let disposed = false
    // Subscribe before draining so a warm open cannot slip between the two.
    const unsubscribe = window.studio.app.onOpenFile((filePath) => {
      handleIncomingPaths([filePath])
    })
    void window.studio.app
      .takeLaunchPaths()
      .then((paths) => {
        if (!disposed && paths.length > 0) handleIncomingPaths(paths)
      })
      .catch(() => {
        // Launch-queue errors are not actionable; drag and picker still work.
      })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [handleIncomingPaths])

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
