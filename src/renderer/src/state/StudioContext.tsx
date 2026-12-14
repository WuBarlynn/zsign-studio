import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  AppMeta,
  CertAsset,
  DeviceConnection,
  EnvStatus,
  InstallRequest,
  IosDevice,
  IpaInfo,
  JobLogLine,
  JobState,
  JobStatus,
  PairingRecordFile,
  SignOptions,
  StudioSettings
} from '@shared/types'
import {
  createSignDraft,
  hasPackageEdits,
  packageFields,
  withClearedPackageFields,
  withPackageFields,
  type PackageFields,
  type SignDraft
} from '../lib/sign-draft'
import { isJobBusy } from '../lib/job-status'
import {
  DEVICE_BURST_WINDOW,
  baseDevicePollDelay,
  devicePollDelay,
  type DevicePollPage
} from '../lib/device-poll'

export type Route = 'sign' | 'devices' | 'certs' | 'pairing' | 'settings'

export interface ToastItem {
  id: string
  kind: 'success' | 'error' | 'info' | 'warning'
  title: string
  message?: string
}

export interface CertImportSeed {
  p12Path?: string
  profilePath?: string
}

export interface StashedDraft {
  sourceName: string
  fields: PackageFields
}

/** A signed output that outlives the job that produced it. */
export interface SignArtifact {
  path: string
  size?: number
  jobId: string
  appName?: string
  bundleId?: string
  /** The unsigned IPA this output came from, used to reload the source later. */
  sourcePath?: string
  /** Device the sign job tried to install to, when install-after-sign was on. */
  udid?: string
  createdAt: number
}

export type SignDraftUpdater =
  | Partial<SignDraft>
  | ((draft: SignDraft) => SignDraft)

interface StudioContextValue {
  meta: AppMeta | null
  settings: StudioSettings | null
  env: EnvStatus | null
  certs: CertAsset[]
  pairing: PairingRecordFile[]
  devices: IosDevice[]
  devicesError?: string
  /** Last successful scan time, shared by the device page and settings. */
  devicesScannedAt: number | null
  /** The last scan failed, so the list above may be out of date. */
  devicesStale: boolean
  /** null until the first scan; false means the usbmux channel itself failed. */
  devicesChannelOk: boolean | null
  loading: {
    boot: boolean
    certs: boolean
    pairing: boolean
    devices: boolean
    env: boolean
    ipa: boolean
  }
  route: Route
  setRoute: (route: Route) => void
  activeCert: CertAsset | undefined
  selectedIpa: IpaInfo | null
  outputPath: string
  outputPathSuggested: boolean
  setOutputPath: (value: string, options?: { suggested?: boolean }) => void
  openIpa: (path: string) => Promise<IpaInfo | null>
  clearIpa: () => void
  signDraft: SignDraft
  updateSignDraft: (patch: SignDraftUpdater) => void
  stashedDraft: StashedDraft | null
  applyStashedDraft: () => void
  dismissStashedDraft: () => void
  jobSourceName: string | null
  signArtifact: SignArtifact | null
  /** Signed outputs of this session, newest first. Records never delete files. */
  recentArtifacts: SignArtifact[]
  clearSignArtifact: () => void
  removeRecentArtifact: (path: string) => void
  updateArtifactPath: (oldPath: string, nextPath: string, size?: number) => void
  refreshCerts: () => Promise<void>
  refreshPairing: () => Promise<void>
  refreshDevices: (silent?: boolean, full?: boolean) => Promise<void>
  refreshEnv: () => Promise<void>
  updateSettings: (patch: Partial<StudioSettings>) => Promise<boolean>
  activeJob: JobState | null
  jobLogs: JobLogLine[]
  startSign: (options: SignOptions) => Promise<JobState | null>
  startInstall: (request: InstallRequest) => Promise<JobState | null>
  pair: (udid: string, connection?: DeviceConnection) => Promise<JobState | null>
  enableWifi: (udid: string, connection?: DeviceConnection) => Promise<JobState | null>
  cancelActiveJob: () => Promise<void>
  clearJob: () => void
  certImportSeed: CertImportSeed | null
  setCertImportSeed: (seed: CertImportSeed | null) => void
  toasts: ToastItem[]
  pushToast: (kind: ToastItem['kind'], title: string, message?: string) => void
  dismissToast: (id: string) => void
}

const StudioContext = createContext<StudioContextValue | null>(null)

const MAX_JOB_LOG_LINES = 1500

function isJobTerminal(status: JobStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'canceled'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function StudioProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [meta, setMeta] = useState<AppMeta | null>(null)
  const [settings, setSettings] = useState<StudioSettings | null>(null)
  const [env, setEnv] = useState<EnvStatus | null>(null)
  const [certs, setCerts] = useState<CertAsset[]>([])
  const [pairing, setPairing] = useState<PairingRecordFile[]>([])
  const [devices, setDevices] = useState<IosDevice[]>([])
  const [devicesError, setDevicesError] = useState<string | undefined>()
  const [devicesScannedAt, setDevicesScannedAt] = useState<number | null>(null)
  const [devicesStale, setDevicesStale] = useState(false)
  const [devicesChannelOk, setDevicesChannelOk] = useState<boolean | null>(null)
  const [route, setRoute] = useState<Route>('sign')
  const [selectedIpa, setSelectedIpa] = useState<IpaInfo | null>(null)
  const [outputPath, setOutputPathState] = useState('')
  const [outputPathSuggested, setOutputPathSuggested] = useState(false)
  const [signDraft, setSignDraft] = useState<SignDraft>(() => createSignDraft())
  const [stashedDraft, setStashedDraft] = useState<StashedDraft | null>(null)
  const [jobSourceName, setJobSourceName] = useState<string | null>(null)
  const [signArtifact, setSignArtifact] = useState<SignArtifact | null>(null)
  const [recentArtifacts, setRecentArtifacts] = useState<SignArtifact[]>([])
  const [loading, setLoading] = useState<StudioContextValue['loading']>({
    boot: true,
    certs: false,
    pairing: false,
    devices: false,
    env: false,
    ipa: false
  })
  const [activeJob, setActiveJob] = useState<JobState | null>(null)
  const [jobLogs, setJobLogs] = useState<JobLogLine[]>([])
  const [certImportSeed, setCertImportSeed] = useState<CertImportSeed | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const settingsRef = useRef<StudioSettings | null>(null)
  const activeJobRef = useRef<JobState | null>(null)
  const handledJobs = useRef<Set<string>>(new Set())
  const deviceRequestInFlight = useRef(false)
  const devicesRef = useRef<IosDevice[]>([])
  const deviceFailures = useRef(0)
  const deviceFastUntil = useRef(0)
  const bootedRef = useRef(false)
  const selectedIpaRef = useRef<IpaInfo | null>(null)
  const signDraftRef = useRef<SignDraft>(signDraft)
  const ipaRequestId = useRef(0)
  const handledCertSeed = useRef(false)
  const jobSeq = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    settingsRef.current = settings
  }, [settings])

  useEffect(() => {
    activeJobRef.current = activeJob
  }, [activeJob])

  useEffect(() => {
    selectedIpaRef.current = selectedIpa
  }, [selectedIpa])

  useEffect(() => {
    signDraftRef.current = signDraft
  }, [signDraft])

  const updateSignDraft = useCallback((patch: SignDraftUpdater): void => {
    setSignDraft((prev) => (typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }))
  }, [])

  const setOutputPath = useCallback(
    (value: string, options?: { suggested?: boolean }): void => {
      setOutputPathState(value)
      setOutputPathSuggested(Boolean(options?.suggested))
    },
    []
  )

  const pushToast = useCallback(
    (kind: ToastItem['kind'], title: string, message?: string): void => {
      const id = crypto.randomUUID()
      setToasts((prev) => [...prev.slice(-4), { id, kind, title, message }])
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id))
      }, kind === 'error' ? 7000 : 4200)
    },
    []
  )

  const dismissToast = useCallback((id: string): void => {
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const setLoadingKey = useCallback(
    (key: keyof StudioContextValue['loading'], value: boolean): void => {
      setLoading((prev) => ({ ...prev, [key]: value }))
    },
    []
  )

  const refreshCerts = useCallback(async (): Promise<void> => {
    setLoadingKey('certs', true)
    try {
      setCerts(await window.studio.certs.list())
    } catch (err) {
      pushToast('error', '读取证书库失败', errorMessage(err))
    } finally {
      setLoadingKey('certs', false)
    }
  }, [pushToast, setLoadingKey])

  const refreshPairing = useCallback(async (): Promise<void> => {
    setLoadingKey('pairing', true)
    try {
      setPairing(await window.studio.pairing.list())
    } catch (err) {
      pushToast('error', '读取配对库失败', errorMessage(err))
    } finally {
      setLoadingKey('pairing', false)
    }
  }, [pushToast, setLoadingKey])

  const refreshDevices = useCallback(
    async (silent = false, full = false): Promise<void> => {
      if (deviceRequestInFlight.current) return
      deviceRequestInFlight.current = true
      if (!silent) setLoadingKey('devices', true)
      try {
        const result = await window.studio.devices.list(full)
        const error = result.error ?? undefined
        const beforeIds = new Set(devicesRef.current.map((device) => device.udid.toLowerCase()))
        const afterIds = new Set(result.devices.map((device) => device.udid.toLowerCase()))
        devicesRef.current = result.devices
        setDevices(result.devices)
        setDevicesError(error)
        setDevicesChannelOk(result.channelOk ?? !error)
        setDevicesScannedAt(result.scannedAt ?? Date.now())
        setDevicesStale(Boolean(error) && result.devices.length > 0)
        deviceFailures.current = error ? deviceFailures.current + 1 : 0
        // A device that vanished may reappear on another channel; poll faster for a while.
        if ([...beforeIds].some((udid) => !afterIds.has(udid))) {
          deviceFastUntil.current = Date.now() + DEVICE_BURST_WINDOW
        }
      } catch (err) {
        setDevicesError(errorMessage(err))
        setDevicesChannelOk(false)
        setDevicesStale(devicesRef.current.length > 0)
        deviceFailures.current += 1
      } finally {
        deviceRequestInFlight.current = false
        if (!silent) setLoadingKey('devices', false)
      }
    },
    [setLoadingKey]
  )

  const refreshEnv = useCallback(async (): Promise<void> => {
    setLoadingKey('env', true)
    try {
      setEnv(await window.studio.env.check())
    } catch (err) {
      pushToast('error', '环境检测失败', errorMessage(err))
    } finally {
      setLoadingKey('env', false)
    }
  }, [pushToast, setLoadingKey])

  const updateSettings = useCallback(
    async (patch: Partial<StudioSettings>): Promise<boolean> => {
      try {
        const next = await window.studio.settings.update(patch)
        setSettings(next)
        return true
      } catch (err) {
        pushToast('error', '保存设置失败', errorMessage(err))
        return false
      }
    },
    [pushToast]
  )

  const openIpa = useCallback(
    async (path: string): Promise<IpaInfo | null> => {
      if (isJobBusy(activeJobRef.current?.status)) {
        pushToast('warning', '任务进行中', '请等待当前任务结束或取消后再切换 IPA')
        return null
      }
      const requestId = ipaRequestId.current + 1
      ipaRequestId.current = requestId
      setLoadingKey('ipa', true)
      try {
        const info = await window.studio.ipa.inspect(path)
        if (ipaRequestId.current !== requestId) return null
        const output = await window.studio.ipa.suggestOutput(path, info.name)
        if (ipaRequestId.current !== requestId) return null

        const previousPath = signDraftRef.current.ipaPath
        const previousFields = packageFields(signDraftRef.current)
        if (previousPath && previousPath !== info.path) {
          // Package options belong to the previous file; keep them aside for explicit reuse.
          setStashedDraft(
            hasPackageEdits(previousFields)
              ? {
                  sourceName: selectedIpaRef.current?.name ?? previousPath.split(/[\\/]/).pop() ?? '上一个 IPA',
                  fields: previousFields
                }
              : null
          )
          setSignDraft((draft) => withClearedPackageFields({ ...draft, ipaPath: info.path }))
        } else {
          setSignDraft((draft) => ({ ...draft, ipaPath: info.path }))
        }

        setSelectedIpa(info)
        setOutputPath(output, { suggested: true })
        setRoute('sign')
        pushToast('success', '已载入 IPA', info.name)
        return info
      } catch (err) {
        if (ipaRequestId.current !== requestId) return null
        pushToast('error', '无法读取 IPA', errorMessage(err))
        return null
      } finally {
        if (ipaRequestId.current === requestId) setLoadingKey('ipa', false)
      }
    },
    [pushToast, setLoadingKey, setOutputPath]
  )

  const clearIpa = useCallback((): void => {
    // A pending inspection must not restore the page after the file was removed.
    ipaRequestId.current += 1
    setLoadingKey('ipa', false)
    setSelectedIpa(null)
    setOutputPath('')
    setStashedDraft(null)
    setSignDraft((draft) => withClearedPackageFields({ ...draft, ipaPath: null }))
  }, [setLoadingKey, setOutputPath])

  const applyStashedDraft = useCallback((): void => {
    if (!stashedDraft) return
    setSignDraft((draft) => withPackageFields(draft, stashedDraft.fields))
    pushToast('info', '已沿用上一个 IPA 的覆盖项', stashedDraft.sourceName)
    setStashedDraft(null)
  }, [pushToast, stashedDraft])

  const dismissStashedDraft = useCallback((): void => {
    setStashedDraft(null)
  }, [])

  const beginJob = useCallback(
    (job: JobState): JobState => {
      const existing = activeJobRef.current
      if (existing && existing.jobId === job.jobId) {
        // A terminal event may have arrived before the start invoke resolved.
        if ((existing.seq ?? 0) < (job.seq ?? 0)) {
          jobSeq.current.set(job.jobId, job.seq ?? 0)
          activeJobRef.current = job
          setActiveJob(job)
        }
        return job
      }
      jobSeq.current.set(job.jobId, job.seq ?? 0)
      activeJobRef.current = job
      setActiveJob(job)
      setJobLogs([])
      // Very short jobs may flush their logs before this invoke resolves.
      void (async () => {
        try {
          const lines = await window.studio.jobs.logs(job.jobId)
          if (activeJobRef.current?.jobId !== job.jobId) return
          setJobLogs((prev) =>
            prev.length >= lines.length ? prev : lines.slice(-MAX_JOB_LOG_LINES)
          )
        } catch {
          // The live stream still fills in as events arrive.
        }
      })()
      return job
    },
    []
  )

  const startSign = useCallback(
    async (options: SignOptions): Promise<JobState | null> => {
      try {
        const job = await window.studio.sign.start(options)
        const source = selectedIpaRef.current
        setJobSourceName(
          source && source.path === options.ipaPath
            ? source.name
            : options.ipaPath.split(/[\\/]/).pop() ?? options.ipaPath
        )
        beginJob(job)
        return job
      } catch (err) {
        pushToast('error', '无法启动签名任务', errorMessage(err))
        return null
      }
    },
    [beginJob, pushToast]
  )

  const startInstall = useCallback(
    async (request: InstallRequest): Promise<JobState | null> => {
      try {
        const job = await window.studio.devices.install(request)
        beginJob(job)
        return job
      } catch (err) {
        pushToast('error', '无法启动安装任务', errorMessage(err))
        return null
      }
    },
    [beginJob, pushToast]
  )

  const pair = useCallback(
    async (udid: string, connection?: DeviceConnection): Promise<JobState | null> => {
      try {
        const job = await window.studio.devices.pair(udid, connection)
        beginJob(job)
        return job
      } catch (err) {
        pushToast('error', '无法启动配对任务', errorMessage(err))
        return null
      }
    },
    [beginJob, pushToast]
  )

  const enableWifi = useCallback(
    async (udid: string, connection?: DeviceConnection): Promise<JobState | null> => {
      try {
        const job = await window.studio.devices.enableWifi(udid, connection)
        beginJob(job)
        return job
      } catch (err) {
        pushToast('error', '无法开启无线连接', errorMessage(err))
        return null
      }
    },
    [beginJob, pushToast]
  )

  const cancelActiveJob = useCallback(async (): Promise<void> => {
    const job = activeJobRef.current
    if (!job || job.status !== 'running') return
    await window.studio.sign.cancel(job.jobId)
  }, [])

  const clearJob = useCallback((): void => {
    activeJobRef.current = null
    setActiveJob(null)
    setJobLogs([])
    setJobSourceName(null)
  }, [])

  const clearSignArtifact = useCallback((): void => {
    setSignArtifact(null)
  }, [])

  const removeRecentArtifact = useCallback((path: string): void => {
    setRecentArtifacts((prev) => prev.filter((item) => item.path !== path))
    setSignArtifact((prev) => (prev?.path === path ? null : prev))
  }, [])

  const updateArtifactPath = useCallback(
    (oldPath: string, nextPath: string, size?: number): void => {
      const patch = (item: SignArtifact): SignArtifact =>
        item.path === oldPath ? { ...item, path: nextPath, size: size ?? item.size } : item
      setRecentArtifacts((prev) => prev.map(patch))
      setSignArtifact((prev) => (prev ? patch(prev) : prev))
    },
    []
  )

  useEffect(() => {
    const unsubscribe = window.studio.jobs.onEvent((event) => {
      const seq = event.seq ?? 0
      if (seq > 0) {
        // Merge by job id and sequence so a late running snapshot cannot rewind a terminal state.
        const last = jobSeq.current.get(event.jobId) ?? 0
        if (seq <= last) return
        jobSeq.current.set(event.jobId, seq)
      }

      if ((event.type === 'log' || event.type === 'logs')) {
        const current = activeJobRef.current
        if (!current || current.jobId !== event.jobId) return
        const incoming =
          event.type === 'logs' ? (event.lines ?? []) : event.line ? [event.line] : []
        if (incoming.length === 0) return
        setJobLogs((prev) => {
          const next = [...prev, ...incoming]
          return next.length > MAX_JOB_LOG_LINES ? next.slice(-MAX_JOB_LOG_LINES) : next
        })
        return
      }
      if (event.type !== 'state' || !event.state) return

      const state = event.state
      const current = activeJobRef.current
      if (
        current &&
        current.jobId === state.jobId &&
        isJobTerminal(current.status) &&
        !isJobTerminal(state.status)
      ) {
        return
      }
      if (
        current &&
        current.jobId !== state.jobId &&
        isJobBusy(current.status) &&
        isJobBusy(state.status)
      ) {
        return
      }
      activeJobRef.current = state
      setActiveJob(state)
      if (state.kind === 'sign' && state.result?.outputPath) {
        // Keep the artifact after a canceled install or a later standalone install.
        const artifact: SignArtifact = {
          path: state.result.outputPath,
          size: state.result.outputSize,
          jobId: state.jobId,
          appName: selectedIpaRef.current?.name,
          bundleId: selectedIpaRef.current?.bundleId,
          sourcePath: selectedIpaRef.current?.path,
          udid: state.result.udid,
          createdAt: state.finishedAt ?? Date.now()
        }
        setSignArtifact(artifact)
        setRecentArtifacts((prev) => [
          artifact,
          ...prev.filter((item) => item.path !== artifact.path)
        ].slice(0, 6))
      }
      if (isJobBusy(state.status)) return
      const key = `${state.jobId}:${state.status}`
      if (handledJobs.current.has(key)) return
      handledJobs.current.add(key)

      if (state.status === 'failed') {
        pushToast('error', state.kind === 'sign' ? '签名失败' : state.kind === 'install' ? '安装失败' : '操作失败', state.error)
      } else if (state.status === 'canceled') {
        pushToast('info', '任务已取消')
      } else if (state.status === 'success') {
          if (state.kind === 'sign') {
            if (state.result?.installed?.ok) {
              pushToast('success', '签名并安装完成', state.result.installed.transport)
            } else if (state.result?.installed && !state.result.installed.ok) {
              pushToast('warning', '签名完成，安装失败', state.result.installed.error)
            } else {
              pushToast('success', '签名完成', state.result?.outputPath)
            }
            if (settingsRef.current?.openOutputAfterSign && state.result?.outputPath) {
              void window.studio.ipa.reveal(state.result.outputPath)
            }
          } else if (state.kind === 'install') {
            pushToast('success', '安装成功', state.result?.transport)
          } else if (state.kind === 'pair') {
            const backup = state.result?.backup
            if (backup && !backup.ok) {
              pushToast(
                'warning',
                '配对成功，备份未完成',
                backup.error ?? '可在配对页重新备份'
              )
            } else {
              pushToast(
                'success',
                '配对成功',
                backup?.fileName ?? '配对文件已保存到配对库'
              )
            }
          } else if (state.kind === 'wifi') {
            if (state.result?.wifiConfirmed === false) {
              pushToast(
                'warning',
                '无线设置尚未确认',
                '设置已提交，但设备未回读确认。请拔掉数据线后刷新设备列表验证。'
              )
            } else {
              pushToast('success', '无线连接已开启', '断开数据线后可通过 Wi-Fi 安装')
            }
          }
        }

        void refreshDevices(true)
        if (state.kind === 'pair') {
          void refreshPairing()
        }
    })
    return unsubscribe
  }, [pushToast, refreshDevices, refreshPairing])

  useEffect(() => {
    if (bootedRef.current) return
    bootedRef.current = true
    void (async () => {
      try {
        const [appMeta, appSettings] = await Promise.all([
          window.studio.app.meta(),
          window.studio.settings.get()
        ])
        setMeta(appMeta)
        setSettings(appSettings)
        // Settings seed the first draft only; signing later must not rewrite those defaults.
        setSignDraft((draft) => ({
          ...draft,
          installAfter: appSettings.autoInstallAfterSign,
          deviceUdid: appSettings.lastDeviceUdid ?? draft.deviceUdid
        }))

        // Reattach to a task that kept running while the UI was reloaded.
        const restored = await window.studio.jobs.active()
        if (restored) {
          const last = jobSeq.current.get(restored.jobId) ?? 0
          if ((restored.seq ?? 0) >= last) {
            jobSeq.current.set(restored.jobId, restored.seq ?? 0)
            activeJobRef.current = restored
            setActiveJob(restored)
            if (restored.kind === 'sign' && restored.result?.outputPath) {
              setSignArtifact({
                path: restored.result.outputPath,
                size: restored.result.outputSize,
                jobId: restored.jobId,
                appName: selectedIpaRef.current?.name,
                udid: restored.result.udid,
                createdAt: restored.finishedAt ?? Date.now()
              })
            }
            const logs = await window.studio.jobs.logs(restored.jobId)
            setJobLogs(logs.slice(-MAX_JOB_LOG_LINES))
          }
        }
      } catch (err) {
        pushToast('error', '应用初始化失败', errorMessage(err))
      } finally {
        setLoadingKey('boot', false)
      }
      void refreshCerts()
      void refreshPairing()
      void refreshDevices(true)
    })()
  }, [pushToast, refreshCerts, refreshDevices, refreshPairing, setLoadingKey])

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const page: DevicePollPage =
      route === 'devices' || route === 'pairing' || route === 'sign' ? route : 'other'
    const nextDelay = (): number =>
      devicePollDelay({
        page,
        installAfter: signDraft.installAfter,
        failures: deviceFailures.current,
        fastUntil: deviceFastUntil.current,
        now: Date.now()
      })
    const schedule = (delay: number): void => {
      if (disposed) return
      timer = window.setTimeout(() => void tick(), delay)
    }
    const tick = async (): Promise<void> => {
      if (disposed) return
      if (document.hidden || isJobBusy(activeJobRef.current?.status)) {
        schedule(Math.max(baseDevicePollDelay(page, signDraft.installAfter), 2000))
        return
      }
      await refreshDevices(true)
      if (!disposed) schedule(nextDelay())
    }
    schedule(baseDevicePollDelay(page, signDraft.installAfter))
    return () => {
      disposed = true
      if (timer) window.clearTimeout(timer)
    }
  }, [refreshDevices, route, signDraft.installAfter])

  useEffect(() => {
    const refreshNow = (): void => {
      if (document.hidden) return
      deviceFastUntil.current = Date.now() + DEVICE_BURST_WINDOW
      void refreshDevices(true)
    }
    const onVisibility = (): void => {
      if (!document.hidden) refreshNow()
    }
    window.addEventListener('focus', refreshNow)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', refreshNow)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [refreshDevices])

  const activeCert = useMemo(() => {
    if (!certs.length) return undefined
    return certs.find((cert) => cert.isActive) ?? certs[0]
  }, [certs])

  useEffect(() => {
    if (loading.boot || loading.certs || activeCert) return
    setSignDraft((draft) => (draft.mode === 'cert' ? { ...draft, mode: 'adhoc' } : draft))
  }, [activeCert, loading.boot, loading.certs])

  useEffect(() => {
    if (handledCertSeed.current || loading.certs || !activeCert) return
    // Only seed the first available identity; a deleted selection must stay empty.
    handledCertSeed.current = true
    setSignDraft((draft) =>
      draft.certId ? draft : { ...draft, certId: activeCert.id, mode: 'cert' }
    )
  }, [activeCert, loading.certs])

  const value: StudioContextValue = {
    meta,
    settings,
    env,
    certs,
    pairing,
    devices,
    devicesError,
    devicesScannedAt,
    devicesStale,
    devicesChannelOk,
    loading,
    route,
    setRoute,
    activeCert,
    selectedIpa,
    outputPath,
    outputPathSuggested,
    setOutputPath,
    openIpa,
    clearIpa,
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
    updateArtifactPath,
    refreshCerts,
    refreshPairing,
    refreshDevices,
    refreshEnv,
    updateSettings,
    activeJob,
    jobLogs,
    startSign,
    startInstall,
    pair,
    enableWifi,
    cancelActiveJob,
    clearJob,
    certImportSeed,
    setCertImportSeed,
    toasts,
    pushToast,
    dismissToast
  }

  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>
}

export function useStudio(): StudioContextValue {
  const context = useContext(StudioContext)
  if (!context) {
    throw new Error('useStudio must be used inside StudioProvider')
  }
  return context
}
