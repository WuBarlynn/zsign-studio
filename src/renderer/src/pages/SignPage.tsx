import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileUp,
  FolderOpen,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Wand2,
  X
} from 'lucide-react'
import { useStudio, type SignArtifact } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, EmptyState, Field, Segmented, Spinner, Switch } from '../components/ui'
import { DropZone } from '../components/DropZone'
import { AppIcon } from '../components/ui'
import { DeviceGlyph } from '../components/DeviceGlyph'
import { JobProgress } from '../components/JobProgress'
import { CopyButton } from '../components/CopyButton'
import { Modal, ConfirmDialog, PromptDialog } from '../components/Modal'
import {
  deviceChannelLabel,
  expiryLabel,
  expiryTone,
  formatBytes,
  formatClock,
  shortUdid
} from '../lib/format'
import { resolveVersionAndBuild } from '../lib/sign-version'
import { isJobBusy } from '../lib/job-status'
import { retryArtifactDecision } from '../lib/artifact'
import {
  applyPreset,
  parsePresets,
  presetDiff,
  presetFromDraft,
  serializePresets,
  upsertPreset,
  PRESET_STORAGE_KEY,
  type SignPreset
} from '../lib/presets'
import type { SignMode } from '../lib/sign-draft'
import type { PreflightIssue, PreflightResult } from '@shared/types'

export function SignPage(): React.JSX.Element {
  const {
    selectedIpa,
    outputPath,
    outputPathSuggested,
    setOutputPath,
    openIpa,
    clearIpa,
    loading,
    certs,
    activeCert,
    devices,
    devicesError,
    activeJob,
    jobLogs,
    startSign,
    startInstall,
    cancelActiveJob,
    clearJob,
    refreshDevices,
    pushToast,
    setRoute,
    signDraft,
    updateSignDraft,
    stashedDraft,
    applyStashedDraft,
    dismissStashedDraft,
    jobSourceName,
    signArtifact,
    recentArtifacts,
    clearSignArtifact,
    removeRecentArtifact,
    updateArtifactPath
  } = useStudio()

  const [password, setPassword] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [lastInstallRequested, setLastInstallRequested] = useState(false)
  const [outputConflictOpen, setOutputConflictOpen] = useState(false)
  const [retryTargetOpen, setRetryTargetOpen] = useState(false)
  const [installCandidate, setInstallCandidate] = useState<SignArtifact | null>(null)
  const [presets, setPresets] = useState<SignPreset[]>(() =>
    parsePresets(localStorage.getItem(PRESET_STORAGE_KEY))
  )
  const [savePresetOpen, setSavePresetOpen] = useState(false)
  const [pendingPreset, setPendingPreset] = useState<SignPreset | null>(null)
  const [missingArtifacts, setMissingArtifacts] = useState<Record<string, boolean>>({})
  const [artifactCheckTick, setArtifactCheckTick] = useState(0)
  const syncedOutputJob = useRef<string | null>(null)
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const preflightRequestId = useRef(0)

  const {
    mode,
    certId,
    bundleId,
    bundleName,
    bundleVersion,
    zipLevel,
    enableDocuments: enableDocs,
    removeExtensions,
    removeWatch,
    removeUisd,
    force,
    dylibs,
    weakInject,
    injectExtensions,
    installAfter,
    deviceUdid
  } = signDraft

  const setMode = (value: SignMode): void => updateSignDraft({ mode: value })
  const setCertId = (value: string): void => updateSignDraft({ certId: value })
  const setBundleId = (value: string): void => updateSignDraft({ bundleId: value })
  const setBundleName = (value: string): void => updateSignDraft({ bundleName: value })
  const setBundleVersion = (value: string): void => updateSignDraft({ bundleVersion: value })
  const setZipLevel = (value: number): void => updateSignDraft({ zipLevel: value })
  const setEnableDocs = (value: boolean): void => updateSignDraft({ enableDocuments: value })
  const setRemoveExtensions = (value: boolean): void => updateSignDraft({ removeExtensions: value })
  const setRemoveWatch = (value: boolean): void => updateSignDraft({ removeWatch: value })
  const setRemoveUisd = (value: boolean): void => updateSignDraft({ removeUisd: value })
  const setForce = (value: boolean): void => updateSignDraft({ force: value })
  const setWeakInject = (value: boolean): void => updateSignDraft({ weakInject: value })
  const setInjectExtensions = (value: boolean): void => updateSignDraft({ injectExtensions: value })
  const setInstallAfter = (value: boolean): void => updateSignDraft({ installAfter: value })
  const setDeviceUdid = (value: string): void => updateSignDraft({ deviceUdid: value })

  useEffect(() => {
    if (!certId || loading.certs) return
    if (certs.some((cert) => cert.id === certId)) return
    updateSignDraft({ certId: '' })
    pushToast('warning', '所选证书已被删除', '请重新选择签名证书')
  }, [certId, certs, loading.certs, pushToast, updateSignDraft])

  useEffect(() => {
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, serializePresets(presets))
    } catch {
      // Storage may be full or blocked; presets then last only for this window.
    }
  }, [presets])

  useEffect(() => {
    // Files may be moved while the window is in the background.
    const onFocus = (): void => setArtifactCheckTick((tick) => tick + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  useEffect(() => {
    let cancelled = false
    if (recentArtifacts.length === 0) {
      setMissingArtifacts({})
      return
    }
    void (async () => {
      const entries = await Promise.all(
        recentArtifacts.map(async (item) => {
          try {
            return [item.path, !(await window.studio.sign.checkOutput(item.path))] as const
          } catch {
            return [item.path, false] as const
          }
        })
      )
      if (!cancelled) setMissingArtifacts(Object.fromEntries(entries))
    })()
    return () => {
      cancelled = true
    }
  }, [recentArtifacts, artifactCheckTick])

  useEffect(() => {
    if (!deviceUdid) {
      if (devices.length > 0) updateSignDraft({ deviceUdid: devices[0].udid })
      return
    }
    const match = devices.find(
      (device) => device.udid.toLowerCase() === deviceUdid.toLowerCase()
    )
    if (match && match.udid !== deviceUdid) updateSignDraft({ deviceUdid: match.udid })
  }, [devices, deviceUdid, updateSignDraft])

  useEffect(() => {
    setFormError(null)
  }, [selectedIpa?.path, mode, certId, installAfter, deviceUdid])

  const selectedCert = useMemo(
    () => certs.find((cert) => cert.id === certId),
    [certId, certs]
  )
  const selectedDevice = useMemo(
    () =>
      devices.find(
        (device) => device.udid.toLowerCase() === (deviceUdid ?? '').toLowerCase()
      ),
    [deviceUdid, devices]
  )
  const certPasswordAvailable = Boolean(
    selectedCert &&
      (selectedCert.hasStoredPassword || selectedCert.passwordStorage === 'legacy')
  )

  useEffect(() => {
    setPassword('')
  }, [certId])

  const busy = isJobBusy(activeJob?.status)
  const effective = resolveVersionAndBuild(
    bundleVersion,
    selectedIpa?.version ?? '',
    selectedIpa?.build ?? ''
  )
  const effectiveVersion = effective.version
  const effectiveBuild = effective.build
  const signJob =
    activeJob && (activeJob.kind === 'sign' || activeJob.kind === 'install') ? activeJob : null
  const artifactJob =
    signArtifact && signJob && signJob.jobId === signArtifact.jobId ? signJob : null
  const standaloneInstallResult =
    signArtifact &&
    activeJob &&
    activeJob.kind === 'install' &&
    activeJob.result?.ipaPath === signArtifact.path
      ? activeJob.result.installed
      : undefined
  const artifactInstall = artifactJob?.result?.installed ?? standaloneInstallResult
  const artifactTargetOnline = Boolean(
    signArtifact?.udid &&
      devices.some(
        (device) => device.udid.toLowerCase() === signArtifact.udid?.toLowerCase()
      )
  )
  const installRequested =
    lastInstallRequested || (signJob?.kind === 'sign' && Boolean(signJob.result?.installed))

  useEffect(() => {
    if (!signJob || !signJob.result?.outputPath) return
    if (syncedOutputJob.current === signJob.jobId) return
    syncedOutputJob.current = signJob.jobId
    // The backend may renumber a conflicting target; keep the draft on the real path.
    setOutputPath(signJob.result.outputPath, { suggested: true })
  }, [setOutputPath, signJob])

  useEffect(() => {
    if (!selectedIpa) {
      preflightRequestId.current += 1
      setPreflight(null)
      return
    }
    const requestId = preflightRequestId.current + 1
    preflightRequestId.current = requestId
    // Typing must not start a backend check per keystroke; late results are dropped below.
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await window.studio.sign.preflight({
            ipaPath: selectedIpa.path,
            outputPath,
            certId: mode === 'cert' ? selectedCert?.id : undefined,
            adhoc: mode === 'adhoc',
            bundleId: bundleId.trim() || undefined,
            bundleName: bundleName.trim() || undefined,
            bundleVersion: bundleVersion.trim() || undefined,
            installAfterSign: installAfter,
            installDeviceUdid: installAfter ? selectedDevice?.udid : undefined,
            installDeviceVersion: installAfter ? selectedDevice?.productVersion : undefined,
            passwordProvided: password.length > 0,
            expectedInputSize: selectedIpa.size,
            expectedInputModifiedMs: selectedIpa.modifiedAt
          })
          if (preflightRequestId.current === requestId) setPreflight(result)
        } catch {
          if (preflightRequestId.current === requestId) setPreflight(null)
        }
      })()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [
    bundleId,
    bundleName,
    bundleVersion,
    certId,
    deviceUdid,
    installAfter,
    mode,
    outputPath,
    password,
    selectedCert?.id,
    selectedDevice?.productVersion,
    selectedIpa
  ])

  const warnings: Array<{ tone: 'warn' | 'danger'; text: string }> = []
  if (mode === 'cert') {
    if (!selectedCert) {
      warnings.push({
        tone: 'warn',
        text:
          certs.length === 0
            ? '还没有可用证书，请先导入证书或切换到 Ad-hoc 模式。'
            : '请选择签名证书，或切换到 Ad-hoc 模式。'
      })
    } else {
      if (expiryTone(selectedCert.notAfter) === 'danger') {
        warnings.push({ tone: 'danger', text: `签名证书已于 ${selectedCert.notAfter?.slice(0, 10)} 过期。` })
      }
      if (expiryTone(selectedCert.profile.expiresAt) === 'danger') {
        warnings.push({ tone: 'danger', text: '描述文件已过期，签名后可能无法安装。' })
      }
      if (
        selectedCert.teamId &&
        selectedCert.profile.teamId &&
        selectedCert.teamId !== selectedCert.profile.teamId
      ) {
        warnings.push({ tone: 'warn', text: '证书 Team ID 与描述文件不一致，签名可能失败。' })
      }
      if (selectedCert.requiresPassword && !certPasswordAvailable && password.length === 0) {
        warnings.push({ tone: 'warn', text: '该证书受密码保护，请填写证书密码。' })
      }
      if (selectedCert.passwordStorage === 'legacy') {
        warnings.push({
          tone: 'warn',
          text: '检测到旧版可逆保存的密码，建议重新输入；签名时会尝试迁移到系统安全存储。'
        })
      }
    }
  }
  if (installAfter && !selectedDevice) {
    warnings.push({ tone: 'warn', text: '已开启签名后安装，但没有选择已连接的设备。' })
  }

  const preflightIssues: PreflightIssue[] = preflight ? [...preflight.issues] : []
  if (preflight && selectedCert?.passwordStorage === 'legacy') {
    preflightIssues.push({
      code: 'LEGACY_PASSWORD',
      scope: 'sign',
      severity: 'warning',
      message: '检测到旧版可逆保存的密码，建议重新输入；签名时会尝试迁移到系统安全存储。'
    })
  }
  const displayIssues: PreflightIssue[] = preflight
    ? preflightIssues
    : warnings.map((warning) => ({
        code: warning.text,
        scope: 'sign' as const,
        severity: warning.tone === 'danger' ? ('block' as const) : ('warning' as const),
        message: warning.text
      }))
  const blockingIssue = preflightIssues.find((item) => item.severity === 'block')
  const signBlocked = Boolean(preflight && !preflight.canSign)
  const installBlocked = Boolean(
    preflight && installAfter && !preflight.canAttemptInstall
  )
  const startDisabled = busy || signBlocked || installBlocked
  const issueFields: Record<string, string> = {
    ipa: 'sign-ipa',
    certId: 'sign-cert',
    password: 'sign-password',
    bundleId: 'sign-bundle-id',
    outputPath: 'sign-output',
    device: 'sign-device'
  }
  const focusIssueField = (item: PreflightIssue): void => {
    const id = item.field ? issueFields[item.field] : undefined
    if (!id) return
    const element = document.getElementById(id)
    if (!element) return
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element.focus({ preventScroll: true })
  }

  const pickIpa = async (): Promise<void> => {
    const path = await window.studio.ipa.pick()
    if (path) await openIpa(path)
  }

  const handleDrop = async (paths: string[]): Promise<void> => {
    if (paths[0]) await openIpa(paths[0])
  }

  const submitSign = async (overwrite: boolean): Promise<void> => {
    if (!selectedIpa) return
    const installRequestedNow = installAfter && Boolean(selectedDevice)
    setLastInstallRequested(installRequestedNow)

    const job = await startSign({
      ipaPath: selectedIpa.path,
      outputPath,
      certId: mode === 'cert' ? selectedCert?.id : undefined,
      password: mode === 'cert' ? (password.length > 0 ? password : undefined) : undefined,
      adhoc: mode === 'adhoc',
      bundleId: bundleId.trim() || undefined,
      bundleName: bundleName.trim() || undefined,
      bundleVersion: bundleVersion.trim() || undefined,
      zipLevel,
      enableDocuments: enableDocs,
      removeExtensions,
      removeWatch,
      removeUISupportedDevices: removeUisd,
      force,
      dylibs,
      weakInject,
      injectExtensions,
      installAfterSign: installRequestedNow,
      installDeviceUdid: installRequestedNow ? selectedDevice?.udid : undefined,
      installDeviceConnection: installRequestedNow ? selectedDevice?.connection : undefined,
      installDeviceVersion: installRequestedNow ? selectedDevice?.productVersion : undefined,
      keepTemp: false,
      overwriteOutput: overwrite
    })
    if (!job) {
      pushToast('error', '签名任务启动失败')
    }
  }

  const handleStart = async (): Promise<void> => {
    setFormError(null)
    if (!selectedIpa) {
      setFormError('请先载入 IPA 文件')
      return
    }
    if (!outputPath.trim() || !outputPath.toLowerCase().endsWith('.ipa')) {
      setFormError('请设置有效的输出路径（.ipa）')
      return
    }
    if (mode === 'cert') {
      if (!selectedCert) {
        setFormError('请选择签名证书，或切换到 Ad-hoc 模式')
        return
      }
      if (selectedCert.requiresPassword && !certPasswordAvailable && password.length === 0) {
        setFormError('请输入证书密码')
        return
      }
    }
    if (installAfter && !selectedDevice) {
      setFormError('请选择一个已连接的设备，或关闭“签名后安装”')
      return
    }

    let exists = false
    try {
      exists = await window.studio.sign.checkOutput(outputPath)
    } catch {
      exists = false
    }
    if (exists && !outputPathSuggested) {
      setOutputConflictOpen(true)
      return
    }
    await submitSign(false)
  }

  const confirmOutputConflict = async (overwrite: boolean): Promise<void> => {
    setOutputConflictOpen(false)
    await submitSign(overwrite)
  }

  const performArtifactInstall = async (artifact: SignArtifact): Promise<void> => {
    if (!selectedDevice) return
    let exists = false
    try {
      exists = await window.studio.sign.checkOutput(artifact.path)
    } catch {
      exists = false
    }
    if (!exists) {
      setMissingArtifacts((prev) => ({ ...prev, [artifact.path]: true }))
      pushToast('error', '签名产物已不可用', '文件可能已被移动或删除，请重新定位或重新签名')
      return
    }
    setRetryTargetOpen(false)
    setInstallCandidate(null)
    await startInstall({
      ipaPath: artifact.path,
      udid: selectedDevice.udid,
      connection: selectedDevice.connection,
      productVersion: selectedDevice.productVersion
    })
  }

  const requestArtifactInstall = (artifact: SignArtifact, force = false): void => {
    const decision = retryArtifactDecision(artifact.udid, selectedDevice?.udid)
    if (decision === 'blocked-no-device' || !selectedDevice) {
      pushToast('warning', '没有可安装的设备', '请连接原目标设备，或在安装目标中选择新设备')
      return
    }
    if (decision === 'confirm-target' && !force) {
      setInstallCandidate(artifact)
      setRetryTargetOpen(true)
      return
    }
    void performArtifactInstall(artifact)
  }

  const revealArtifact = async (artifact: SignArtifact): Promise<void> => {
    try {
      await window.studio.ipa.reveal(artifact.path)
    } catch (err) {
      let missing = false
      try {
        missing = !(await window.studio.sign.checkOutput(artifact.path))
      } catch {
        missing = false
      }
      if (missing) {
        setMissingArtifacts((prev) => ({ ...prev, [artifact.path]: true }))
      }
      pushToast(
        'error',
        missing ? '产物文件已移动或删除' : '无法显示文件',
        missing ? '可点击“重新定位”指向新的文件位置' : err instanceof Error ? err.message : String(err)
      )
    }
  }

  const reloadArtifactSource = async (artifact: SignArtifact): Promise<void> => {
    if (!artifact.sourcePath) {
      pushToast('warning', '没有源文件记录', '可点击“更换 IPA”重新选择源文件')
      return
    }
    const info = await openIpa(artifact.sourcePath)
    if (!info) pushToast('warning', '源文件不可用', '原 IPA 可能已被移动或删除')
  }

  /** A relocated file must still be the app this record was signed for. */
  const relocateArtifact = async (artifact: SignArtifact): Promise<void> => {
    const path = await window.studio.ipa.pick()
    if (!path) return
    try {
      const info = await window.studio.ipa.inspect(path)
      const mismatch = artifact.bundleId
        ? info.bundleId !== artifact.bundleId
        : Boolean(artifact.appName && info.name !== artifact.appName)
      if (mismatch) {
        pushToast(
          'error',
          '文件与记录不匹配',
          `选择的是 ${info.name}（${info.bundleId}），记录为 ${artifact.appName ?? '未知应用'}（${artifact.bundleId ?? '未知 ID'}）`
        )
        return
      }
      updateArtifactPath(artifact.path, path, info.size)
      setMissingArtifacts((prev) => ({ ...prev, [path]: false }))
      pushToast('success', '产物已重新定位', path)
    } catch (err) {
      pushToast('error', '无法读取所选文件', err instanceof Error ? err.message : String(err))
    }
  }

  const presetCertLabel = (id: string): string => {
    if (!id) return '未选择'
    return certs.find((cert) => cert.id === id)?.displayName ?? '已删除证书'
  }

  const pendingPresetDiff = pendingPreset
    ? presetDiff(pendingPreset, signDraft, {
        currentAppBundleId: selectedIpa?.bundleId,
        certIds: certs.map((cert) => cert.id),
        certLabel: presetCertLabel
      })
    : null

  const savePreset = (name: string): void => {
    if (!selectedIpa) return
    const preset = presetFromDraft(signDraft, {
      id: crypto.randomUUID(),
      name,
      appBundleId: selectedIpa.bundleId
    })
    setPresets(upsertPreset(presets, preset))
    setSavePresetOpen(false)
    pushToast(
      'success',
      '预设已保存',
      `${preset.name} · ${preset.mode === 'cert' ? presetCertLabel(preset.certId) : 'Ad-hoc'}`
    )
  }

  const applyPendingPreset = (): void => {
    if (!pendingPreset) return
    const missingCert = Boolean(pendingPresetDiff?.missingCert)
    updateSignDraft((draft) => {
      const next = applyPreset(draft, pendingPreset)
      return missingCert ? { ...next, certId: '' } : next
    })
    setPendingPreset(null)
    if (missingCert) {
      pushToast('warning', '预设中的证书已删除', '请重新选择签名证书')
    } else {
      pushToast('success', '已套用预设', pendingPreset.name)
    }
  }

  const deletePreset = (preset: SignPreset): void => {
    setPresets((prev) => prev.filter((item) => item.id !== preset.id))
    pushToast('info', '预设已删除', preset.name)
  }

  const chooseOutput = async (): Promise<void> => {
    const selected = await window.studio.sign.pickOutput(outputPath || `${selectedIpa?.name ?? 'App'}-signed.ipa`)
    if (selected) setOutputPath(selected)
  }

  const addDylibs = async (): Promise<void> => {
    const paths = await window.studio.sign.pickDylibs()
    if (paths.length) {
      updateSignDraft((draft) => ({
        ...draft,
        dylibs: Array.from(new Set([...draft.dylibs, ...paths]))
      }))
    }
  }

  const removeDylib = (path: string): void => {
    updateSignDraft((draft) => ({
      ...draft,
      dylibs: draft.dylibs.filter((item) => item !== path)
    }))
  }

  if (!selectedIpa) {
    return (
      <div className="page">
        <PageHeader
          kicker="SIGN"
          title="签名"
          description="拖入 IPA，选择证书，一键完成重签名并安装到 iPhone / iPad。"
          actions={
            <Button variant="primary" icon={<FolderOpen size={15} />} onClick={() => void pickIpa()}>
              选择 IPA
            </Button>
          }
        />

        <div className="sign-empty-grid">
          <DropZone accept={['ipa']} onPaths={(paths) => void handleDrop(paths)} onClick={() => void pickIpa()} className="hero-dropzone">
            <div className="hero-drop">
              <div className="hero-orb">
                {loading.ipa ? <Spinner /> : <FileUp size={34} />}
              </div>
              <h2>{loading.ipa ? '正在解析 IPA…' : '把 IPA 拖到这里'}</h2>
              <p>或点击选择文件。载入后可以配置证书、Bundle ID、注入 dylib，并直接安装到已连接设备。</p>
            </div>
          </DropZone>

          <div className="sign-empty-side">
            <div className="card quick-card">
              <div className="quick-card-head">
                <span className="quick-icon">
                  <ShieldCheck size={18} />
                </span>
                <div>
                  <div className="quick-title">当前证书</div>
                  <div className="quick-sub">默认签名身份</div>
                </div>
              </div>
              {activeCert ? (
                <div className="quick-body">
                  <div className="quick-name">{activeCert.displayName}</div>
                  <div className="quick-meta">{activeCert.profile.name || activeCert.commonName}</div>
                  <div className="quick-row">
                    <Badge variant={expiryTone(activeCert.notAfter) === 'danger' ? 'danger' : 'outline'}>
                      {expiryLabel(activeCert.notAfter)}
                    </Badge>
                    <Badge variant="info">{activeCert.teamId ?? '未知团队'}</Badge>
                  </div>
                </div>
              ) : (
                <div className="quick-body">
                  <div className="quick-meta">还没有导入证书</div>
                  <Button size="sm" variant="subtle" onClick={() => setRoute('certs')}>
                    去导入证书
                  </Button>
                </div>
              )}
            </div>

            <div className="card quick-card">
              <div className="quick-card-head">
                <span className="quick-icon quick-icon-green">
                  <Smartphone size={18} />
                </span>
                <div>
                  <div className="quick-title">已连接设备</div>
                  <div className="quick-sub">USB 或同一 Wi-Fi 下的设备</div>
                </div>
              </div>
              <div className="quick-body">
                {devices.length > 0 ? (
                  devices.slice(0, 3).map((device) => (
                    <div key={device.udid} className="quick-device">
                      <span className="quick-device-dot" />
                      <span className="quick-device-name">{device.name}</span>
                      <span className="quick-device-meta">
                        iOS {device.productVersion || '—'} · {deviceChannelLabel(device)}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="quick-meta">{devicesError ? '设备通道不可用' : '未检测到设备'}</div>
                )}
                <div className="quick-actions">
                  <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void refreshDevices(false, true)} loading={loading.devices}>
                    刷新
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRoute('devices')}>
                    设备管理
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <PageHeader
        kicker="SIGN"
        title="签名"
        description="配置签名身份与安装选项，然后开始重签名。"
        actions={
          <>
            <Button
              variant="subtle"
              icon={<FolderOpen size={15} />}
              onClick={() => void pickIpa()}
              disabled={busy}
            >
              更换 IPA
            </Button>
            <Button
              variant="primary"
              icon={installAfter ? <Rocket size={15} /> : <Wand2 size={15} />}
              loading={busy}
              disabled={startDisabled}
              onClick={() => void handleStart()}
            >
              {installAfter ? '签名并安装' : '开始签名'}
            </Button>
          </>
        }
      />

      <section className="compact-actionbar">
        <div className="compact-actionbar-copy">
          <strong>{installAfter ? selectedDevice?.name ?? '未选择安装设备' : '仅签名'}</strong>
          <span title={blockingIssue?.message ?? displayIssues[0]?.message}>
            {blockingIssue?.message ?? displayIssues[0]?.message ?? '配置检查通过'}
          </span>
        </div>
        <Button
          variant="primary"
          icon={installAfter ? <Rocket size={15} /> : <Wand2 size={15} />}
          loading={busy}
          disabled={startDisabled}
          onClick={() => void handleStart()}
        >
          {installAfter ? '签名并安装' : '开始签名'}
        </Button>
      </section>

      <div className="sign-layout">
        <div className="sign-main">
          {formError ? (
            <div className="banner banner-danger form-banner">
              <AlertTriangle size={16} />
              <div>{formError}</div>
            </div>
          ) : null}

          {signJob ? (
            <JobProgress
              job={signJob}
              logs={jobLogs}
              installRequested={installRequested}
              onCancel={() => void cancelActiveJob()}
              onDismiss={clearJob}
            />
          ) : null}

          {signArtifact ? (
            <div className="result-strip result-artifact">
              <div className="result-main">
                {artifactInstall?.ok ? <CheckCircle2 size={18} /> : <FileUp size={18} />}
                <div>
                  <div className="result-title">
                    {artifactInstall?.ok ? '已安装到设备' : '签名产物已生成'}
                    {signJob?.jobId === signArtifact.jobId && signJob.status === 'canceled'
                      ? '（后续步骤已取消）'
                      : ''}
                  </div>
                  <div className="result-path" title={signArtifact.path}>
                    {signArtifact.path}
                  </div>
                  {artifactInstall && !artifactInstall.ok ? (
                    <div className="result-note result-note-danger">
                      {artifactInstall.error ?? '安装未成功，可重试安装'}
                    </div>
                  ) : null}
                  {!artifactInstall && signArtifact.udid ? (
                    <div className="result-note">
                      目标设备 {shortUdid(signArtifact.udid)}
                      {artifactTargetOnline ? ' · 已连接' : ' · 当前未连接'}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="result-actions">
                {artifactInstall?.ok ? (
                  <Badge variant="success">已安装 · {artifactInstall.transport}</Badge>
                ) : (
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => signArtifact && requestArtifactInstall(signArtifact)}
                    disabled={busy || !selectedDevice}
                    title={
                      !selectedDevice
                        ? '请先连接设备并在安装目标中选择'
                        : signArtifact.udid &&
                            signArtifact.udid.toLowerCase() !== selectedDevice.udid.toLowerCase()
                          ? '目标设备已变化，点击后需要确认'
                          : '重新安装该产物'
                    }
                  >
                    重试安装
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="subtle"
                  onClick={() => void window.studio.ipa.reveal(signArtifact.path)}
                >
                  在文件夹中显示
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    clearJob()
                    clearSignArtifact()
                    clearIpa()
                  }}
                >
                  再签一个
                </Button>
              </div>
            </div>
          ) : null}

          <section className="card app-card" id="sign-ipa" tabIndex={-1}>
            <div className="app-card-main">
              <AppIcon src={selectedIpa.iconDataUrl} name={selectedIpa.name} size={66} />
              <div className="app-card-copy">
                <div className="app-card-title-row">
                  <h2>{selectedIpa.name}</h2>
                  <Badge variant="outline">{selectedIpa.version}</Badge>
                  {selectedIpa.build !== selectedIpa.version ? (
                    <Badge variant="default">Build {selectedIpa.build}</Badge>
                  ) : null}
                </div>
                <div className="bundle-id-row">
                  <code>{selectedIpa.bundleId}</code>
                  <CopyButton value={selectedIpa.bundleId} />
                </div>
                <div className="app-card-meta">
                  <span>{formatBytes(selectedIpa.size)}</span>
                  <span className="dot-sep" />
                  <span>{selectedIpa.fileName}</span>
                  {selectedIpa.minOs ? (
                    <>
                      <span className="dot-sep" />
                      <span>最低 iOS {selectedIpa.minOs}</span>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="app-card-actions">
              <Button size="sm" variant="ghost" icon={<FolderOpen size={15} />} onClick={() => void window.studio.ipa.reveal(selectedIpa.path)}>
                显示文件
              </Button>
              <Button size="sm" variant="ghost" icon={<X size={15} />} onClick={clearIpa} disabled={busy}>
                移除
              </Button>
            </div>
          </section>

          {stashedDraft ? (
            <div className="inline-warning">
              <AlertTriangle size={14} />
              <span style={{ flex: 1 }}>已重置「{stashedDraft.sourceName}」的覆盖项</span>
              <Button size="sm" variant="ghost" onClick={applyStashedDraft}>
                沿用
              </Button>
              <button className="icon-btn" onClick={dismissStashedDraft} aria-label="忽略沿用提示">
                <X size={14} />
              </button>
            </div>
          ) : null}

          <section className="card">
            <div className="section-head">
              <div>
                <h2>签名方式</h2>
                <p>使用 p12 证书与 mobileprovision 描述文件，或仅做 Ad-hoc 签名。</p>
              </div>
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'cert', label: '证书签名', icon: <ShieldCheck size={14} /> },
                  { value: 'adhoc', label: 'Ad-hoc', icon: <KeyRound size={14} /> }
                ]}
              />
            </div>

            {mode === 'cert' ? (
              certs.length === 0 ? (
                <div className="inline-empty">
                  <div>
                    <div className="inline-empty-title">还没有可用证书</div>
                    <div className="inline-empty-sub">导入 .p12 证书与 .mobileprovision 描述文件后即可签名。</div>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => setRoute('certs')}>
                    去导入证书
                  </Button>
                </div>
              ) : (
                <div className="form-grid">
                  <Field label="签名证书" required hint="可在「证书」页面管理多个签名身份">
                    <select id="sign-cert" className="input select" value={selectedCert?.id ?? ''} onChange={(event) => setCertId(event.target.value)}>
                      {selectedCert ? null : (
                        <option value="" disabled>
                          请选择签名证书
                        </option>
                      )}
                      {certs.map((cert) => (
                        <option key={cert.id} value={cert.id}>
                          {cert.displayName} · {cert.teamId ?? '未知团队'}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {selectedCert ? (
                    <Field label="描述文件" hint={selectedCert.profile.uuid ? `UUID ${selectedCert.profile.uuid}` : undefined}>
                      <div className="readonly-box">{selectedCert.profile.name || '未命名描述文件'}</div>
                    </Field>
                  ) : null}
                  {selectedCert &&
                  (selectedCert.requiresPassword ||
                    selectedCert.hasStoredPassword ||
                    selectedCert.passwordStorage === 'legacy') ? (
                    <Field
                      label="证书密码"
                      hint={
                        selectedCert.hasStoredPassword
                          ? '密码已使用系统安全存储保存，留空即可；若系统存储被锁定会提示输入'
                          : selectedCert.passwordStorage === 'legacy'
                            ? '检测到旧版可逆保存的密码，建议重新输入；留空将尝试迁移'
                            : '该 .p12 受密码保护'
                      }
                      required={selectedCert.requiresPassword && !certPasswordAvailable}
                    >
                      <input
                        id="sign-password"
                        className="input"
                        type="password"
                        value={password}
                        placeholder={
                          selectedCert.hasStoredPassword
                            ? '••••••••（已保存）'
                            : selectedCert.passwordStorage === 'legacy'
                              ? '旧版密码待迁移，留空将尝试使用'
                              : '输入证书密码'
                        }
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete="off"
                      />
                    </Field>
                  ) : null}
                  {selectedCert ? (
                    <div className="cert-inline-meta">
                      <Badge variant={expiryTone(selectedCert.notAfter) === 'danger' ? 'danger' : expiryTone(selectedCert.notAfter) === 'warn' ? 'warning' : 'success'}>
                        证书 {expiryLabel(selectedCert.notAfter)}
                      </Badge>
                      <Badge variant={expiryTone(selectedCert.profile.expiresAt) === 'danger' ? 'danger' : 'outline'}>
                        描述文件 {expiryLabel(selectedCert.profile.expiresAt)}
                      </Badge>
                      {selectedCert.profile.getTaskAllow ? <Badge variant="info">开发版</Badge> : null}
                      {selectedCert.profile.provisionsAllDevices ? <Badge variant="violet">全设备</Badge> : null}
                    </div>
                  ) : null}
                </div>
              )
            ) : (
              <div className="info-panel">
                <KeyRound size={18} />
                <div>
                  <div className="info-title">Ad-hoc 签名</div>
                  <div className="info-text">
                    不需要证书与描述文件，适用于越狱设备、TrollStore 或本机调试。未越狱的普通 iOS 设备无法直接安装 Ad-hoc 签名包。
                  </div>
                </div>
              </div>
            )}
          </section>

          <section className="card">
            <div className="section-head">
              <div>
                <h2>输出与覆盖项</h2>
                <p>留空则保留 IPA 原有信息。</p>
              </div>
            </div>
            <div className="form-grid form-grid-2">
              <Field label="Bundle Identifier" hint="留空保留原 Bundle ID">
                <input
                  id="sign-bundle-id"
                  className="input"
                  value={bundleId}
                  placeholder={selectedIpa.bundleId}
                  onChange={(event) => setBundleId(event.target.value)}
                  spellCheck={false}
                />
              </Field>
              <Field label="显示名称" hint="安装到桌面后的应用名称">
                <input
                  className="input"
                  value={bundleName}
                  placeholder={selectedIpa.name}
                  onChange={(event) => setBundleName(event.target.value)}
                />
              </Field>
              <Field
                label="版本号与 Build"
                hint="会同时写入 CFBundleShortVersionString 和 CFBundleVersion"
              >
                <input
                  className="input"
                  value={bundleVersion}
                  placeholder={selectedIpa.build !== selectedIpa.version ? `${selectedIpa.version} / Build ${selectedIpa.build}` : selectedIpa.version}
                  onChange={(event) => setBundleVersion(event.target.value)}
                />
              </Field>
              <Field label="输出文件" required hint="建议使用新的文件名，避免覆盖原始 IPA">
                <div className="input-row">
                  <input id="sign-output" className="input" value={outputPath} onChange={(event) => setOutputPath(event.target.value)} />
                  <Button variant="subtle" onClick={() => void chooseOutput()} disabled={busy}>
                    选择
                  </Button>
                </div>
              </Field>
            </div>
          </section>

          <section className="card">
            <button className="disclosure" onClick={() => setAdvancedOpen((value) => !value)}>
              <span className="disclosure-left">
                <span className="quick-icon">
                  <SlidersHorizontal size={17} />
                </span>
                <span>
                  <span className="disclosure-title">高级选项</span>
                  <span className="disclosure-sub">Bundle 清理、dylib 注入、压缩等级</span>
                </span>
              </span>
              <ChevronDown size={18} className={advancedOpen ? 'rotate-180' : ''} />
            </button>

            {advancedOpen ? (
              <div className="advanced-body">
                <div className="switch-grid">
                  <Switch label="移除 App 扩展" description="删除 PlugIns / Extensions" checked={removeExtensions} onChange={setRemoveExtensions} />
                  <Switch label="移除 Watch App" description="删除内嵌的 watchOS 应用" checked={removeWatch} onChange={setRemoveWatch} />
                  <Switch label="移除设备限制" description="删除 UISupportedDevices" checked={removeUisd} onChange={setRemoveUisd} />
                  <Switch label="启用文件共享" description="UIFileSharingEnabled / 文档浏览器" checked={enableDocs} onChange={setEnableDocs} />
                  <Switch label="强制重新签名" description="忽略 .zsign_cache 缓存" checked={force} onChange={setForce} />
                </div>

                <div className="advanced-row">
                  <Field label="压缩等级" hint="0 表示不重新压缩，9 压缩率最高">
                    <select className="input select" value={zipLevel} onChange={(event) => setZipLevel(Number(event.target.value))}>
                      {Array.from({ length: 10 }, (_, index) => (
                        <option key={index} value={index}>
                          {index === 0 ? '0 · 快速（默认）' : `${index} · ${index >= 7 ? '高压缩' : '标准'}`}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="dylib-head">
                    <div className="field-label">注入 dylib</div>
                    <Button size="sm" variant="subtle" icon={<Plus size={14} />} onClick={() => void addDylibs()}>
                      添加
                    </Button>
                  </div>
                </div>

                {dylibs.length > 0 ? (
                  <div className="dylib-list">
                    {dylibs.map((dylib) => (
                      <span key={dylib} className="dylib-chip" title={dylib}>
                        <span className="dylib-name">{dylib.split(/[\\/]/).pop()}</span>
                        <button className="dylib-remove" onClick={() => removeDylib(dylib)} aria-label="移除">
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="switch-grid">
                  <Switch label="弱注入" description="使用 LC_LOAD_WEAK_DYLIB" checked={weakInject} onChange={setWeakInject} />
                  <Switch label="注入到扩展" description="同时注入 App 扩展" checked={injectExtensions} onChange={setInjectExtensions} />
                </div>
              </div>
            ) : null}
          </section>
        </div>
        <aside className="sign-side">
          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>签名预设</h2>
                <p>复用证书与包选项</p>
              </div>
              <Button
                size="sm"
                variant="subtle"
                icon={<Plus size={14} />}
                onClick={() => setSavePresetOpen(true)}
                disabled={!selectedIpa || busy}
                title={!selectedIpa ? '请先载入 IPA' : '把当前证书与选项保存为预设'}
              >
                保存
              </Button>
            </div>
            {presets.length === 0 ? (
              <p className="side-hint">
                预设只保存证书与包选项，不包含密码、输出路径或安装目标。
              </p>
            ) : (
              <div className="preset-list">
                {presets.map((preset) => (
                  <div className="preset-row" key={preset.id}>
                    <button
                      className="preset-main"
                      onClick={() => setPendingPreset(preset)}
                      disabled={busy}
                      title={`套用「${preset.name}」`}
                    >
                      <strong>{preset.name}</strong>
                      <span>
                        {preset.mode === 'cert' ? presetCertLabel(preset.certId) : 'Ad-hoc 签名'}
                        {preset.appBundleId ? ` · ${preset.appBundleId}` : ''}
                      </span>
                    </button>
                    <button
                      className="icon-btn"
                      aria-label={`删除预设 ${preset.name}`}
                      onClick={() => deletePreset(preset)}
                      disabled={busy}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>安装目标</h2>
                <p>签名完成后直接安装到设备</p>
              </div>
              <button className="icon-btn" onClick={() => void refreshDevices(false, true)} aria-label="刷新设备">
                <RefreshCw size={15} className={loading.devices ? 'spin' : ''} />
              </button>
            </div>

            <Switch
              checked={installAfter}
              onChange={setInstallAfter}
              label="签名后立即安装"
              description={devices.length > 0 ? `${devices.length} 台设备可用` : '未检测到设备'}
            />

            <div className="device-choice-list" id="sign-device" tabIndex={-1}>
              {devices.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Smartphone size={22} />}
                  title="未检测到设备"
                  description={devicesError ?? '用数据线连接设备，或确保设备与电脑在同一 Wi-Fi。'}
                  actions={
                    <>
                      <Button size="sm" variant="subtle" onClick={() => void refreshDevices(false, true)}>
                        刷新
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRoute('devices')}>
                        设备管理
                      </Button>
                    </>
                  }
                />
              ) : (
                devices.map((device) => (
                  <button
                    key={device.udid}
                    className={device.udid === deviceUdid ? 'device-choice device-choice-active' : 'device-choice'}
                    onClick={() => setDeviceUdid(device.udid)}
                  >
                    <DeviceGlyph deviceClass={device.deviceClass} size={19} />
                    <span className="device-choice-copy">
                      <span className="device-choice-name">{device.name}</span>
                      <span className="device-choice-meta">
                        {device.modelName} · iOS {device.productVersion || '—'}
                      </span>
                    </span>
                    <Badge
                      variant={
                        device.channels?.includes('USB')
                          ? 'success'
                          : device.connection === 'Network'
                            ? 'info'
                            : 'outline'
                      }
                    >
                      {deviceChannelLabel(device)}
                    </Badge>
                  </button>
                ))
              )}
              {deviceUdid && devices.length > 0 && !selectedDevice ? (
                <div className="inline-warning">
                  <AlertTriangle size={14} />
                  上次选择的设备 {shortUdid(deviceUdid)} 当前未连接
                </div>
              ) : null}
            </div>
          </section>

          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>本次任务</h2>
                <p>签名前检查</p>
              </div>
            </div>
            <div className="summary-list">
              <div className="summary-row">
                <span>应用</span>
                <strong>{selectedIpa.name}</strong>
              </div>
              {signJob && jobSourceName ? (
                <div className="summary-row">
                  <span>签名来源</span>
                  <strong title={jobSourceName}>{jobSourceName}</strong>
                </div>
              ) : null}
              <div className="summary-row">
                <span>版本</span>
                <strong>{effectiveVersion}</strong>
              </div>
              <div className="summary-row">
                <span>Build</span>
                <strong>{effectiveBuild}</strong>
              </div>
              <div className="summary-row">
                <span>方式</span>
                <strong>{mode === 'adhoc' ? 'Ad-hoc 签名' : '证书签名'}</strong>
              </div>
              <div className="summary-row">
                <span>证书</span>
                <strong>{mode === 'adhoc' ? '不需要' : selectedCert?.displayName ?? '未选择'}</strong>
              </div>
              <div className="summary-row">
                <span>描述文件</span>
                <strong>{mode === 'adhoc' ? '不需要' : selectedCert?.profile.name ?? '—'}</strong>
              </div>
              <div className="summary-row">
                <span>团队</span>
                <strong>{mode === 'adhoc' ? '—' : selectedCert?.teamId ?? '—'}</strong>
              </div>
              <div className="summary-row">
                <span>安装</span>
                <strong>{installAfter ? selectedDevice?.name ?? '未选择设备' : '不安装'}</strong>
              </div>
            </div>

            {displayIssues.length > 0 ? (
              <div className="warning-list">
                {displayIssues.map((item) => {
                  const actionable = Boolean(item.field && issueFields[item.field])
                  const tone = item.severity === 'block' ? ' warning-danger' : ''
                  const content = (
                    <>
                      <AlertTriangle size={14} />
                      <span>{item.message}</span>
                    </>
                  )
                  return actionable ? (
                    <button
                      key={`${item.code}-${item.message}`}
                      type="button"
                      className={`warning-item warning-item-action${tone}`}
                      onClick={() => focusIssueField(item)}
                      title="定位到相关设置"
                    >
                      {content}
                    </button>
                  ) : (
                    <div key={`${item.code}-${item.message}`} className={`warning-item${tone}`}>
                      {content}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="all-good">
                <CheckCircle2 size={15} />
                配置检查通过
              </div>
            )}
          </section>

          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>最近产物</h2>
                <p>仅本次会话，不会删除文件</p>
              </div>
            </div>
            {recentArtifacts.length === 0 ? (
              <p className="side-hint">
                完成一次签名后，可以在这里仅安装、载入源文件或重新定位已移动的产物。
              </p>
            ) : (
              <div className="recent-list">
                {recentArtifacts.map((item) => {
                  const missing = Boolean(missingArtifacts[item.path])
                  const isCurrent = signArtifact?.path === item.path
                  return (
                    <div
                      className={isCurrent ? 'recent-row recent-row-current' : 'recent-row'}
                      key={item.path}
                    >
                      <div className="recent-head">
                        <strong>{item.appName ?? item.path.split('/').pop()}</strong>
                        <span>{formatClock(item.createdAt)}</span>
                      </div>
                      <div className="recent-path" title={item.path}>
                        {item.path}
                      </div>
                      {missing ? (
                        <div className="inline-warning">
                          <AlertTriangle size={13} />
                          文件已移动或删除，重新定位后才能安装
                        </div>
                      ) : null}
                      <div className="recent-actions">
                        {missing ? (
                          <Button
                            size="sm"
                            variant="subtle"
                            onClick={() => void relocateArtifact(item)}
                            disabled={busy}
                          >
                            重新定位
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="subtle"
                              onClick={() => requestArtifactInstall(item)}
                              disabled={busy || !selectedDevice}
                              title={!selectedDevice ? '请先选择安装设备' : '把该产物安装到所选设备'}
                            >
                              仅安装
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => void revealArtifact(item)}>
                              显示
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void reloadArtifactSource(item)}
                          disabled={!item.sourcePath || busy}
                          title={item.sourcePath ?? '没有记录源文件'}
                        >
                          载入源文件
                        </Button>
                        <button
                          className="icon-btn"
                          aria-label="移除记录"
                          title="仅移除记录，不删除磁盘文件"
                          onClick={() => removeRecentArtifact(item.path)}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </aside>
      </div>

      <Modal
        open={outputConflictOpen}
        title="输出文件已存在"
        description="签名结果不会直接覆盖已有文件，请选择处理方式。"
        onClose={() => setOutputConflictOpen(false)}
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOutputConflictOpen(false)}>
              取消
            </Button>
            <Button variant="subtle" onClick={() => void confirmOutputConflict(false)}>
              保留两份
            </Button>
            <Button variant="primary" onClick={() => void confirmOutputConflict(true)}>
              替换目标
            </Button>
          </>
        }
      >
        <div className="inline-warning">
          <AlertTriangle size={14} />
          <span style={{ flex: 1 }}>
            保留两份会自动编号保存；替换会覆盖当前目标文件，且仅当它未被其他程序修改时执行。
          </span>
        </div>
        <div className="readonly-box mono" style={{ marginTop: 10 }} title={outputPath}>
          {outputPath}
        </div>
      </Modal>

      <ConfirmDialog
        open={retryTargetOpen && Boolean(installCandidate)}
        title="安装到其他设备？"
        description={
          installCandidate && selectedDevice
            ? `该产物原本用于 ${shortUdid(installCandidate.udid ?? '未知设备')}。现在将安装到 ${selectedDevice.name}（${shortUdid(selectedDevice.udid)}），请确认设备已解锁并已信任本机。`
            : '目标设备与签名时不同，请确认后再继续安装。'
        }
        confirmLabel="仍要安装"
        onConfirm={() => {
          if (installCandidate) void performArtifactInstall(installCandidate)
        }}
        onClose={() => {
          setRetryTargetOpen(false)
          setInstallCandidate(null)
        }}
      />

      <PromptDialog
        open={savePresetOpen}
        title="保存签名预设"
        label="预设名称"
        initialValue={selectedIpa ? `${selectedIpa.name} 配置` : ''}
        placeholder="例如：日常测试签名"
        confirmLabel="保存预设"
        onConfirm={savePreset}
        onClose={() => setSavePresetOpen(false)}
      />

      <Modal
        open={Boolean(pendingPreset)}
        title={pendingPreset ? `套用预设「${pendingPreset.name}」` : '套用预设'}
        description="只应用证书与包选项；输出路径、安装目标和 dylib 列表保持不变。"
        onClose={() => setPendingPreset(null)}
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingPreset(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={applyPendingPreset}>
              套用
            </Button>
          </>
        }
      >
        {pendingPresetDiff?.appMismatch ? (
          <div className="inline-warning">
            <AlertTriangle size={14} />
            <span>
              该预设保存自 {pendingPresetDiff.presetAppBundleId}，当前 IPA 是{' '}
              {pendingPresetDiff.currentAppBundleId ?? '未知应用'}，包名等覆盖项可能不合适。
            </span>
          </div>
        ) : null}
        {pendingPresetDiff?.missingCert ? (
          <div className="inline-warning">
            <AlertTriangle size={14} />
            <span>预设引用的证书已被删除，套用后需要重新选择证书。</span>
          </div>
        ) : null}
        {pendingPresetDiff && pendingPresetDiff.changes.length > 0 ? (
          <div className="preset-diff">
            <div className="preset-diff-head">
              <span>项目</span>
              <span>当前</span>
              <span>预设</span>
            </div>
            {pendingPresetDiff.changes.map((change) => (
              <div className="preset-diff-row" key={change.label}>
                <span>{change.label}</span>
                <span title={change.current}>{change.current}</span>
                <span title={change.preset}>{change.preset}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="modal-text">当前配置与预设一致，套用不会产生变化。</p>
        )}
      </Modal>
    </div>
  )
}
