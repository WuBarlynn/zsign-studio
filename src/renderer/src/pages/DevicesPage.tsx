import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Download,
  FolderOpen,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Usb,
  Wifi
} from 'lucide-react'
import { useStudio } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, EmptyState, Field, Spinner } from '../components/ui'
import { AppIcon } from '../components/ui'
import { CopyButton } from '../components/CopyButton'
import { DeviceGlyph } from '../components/DeviceGlyph'
import { DropZone } from '../components/DropZone'
import { JobProgress } from '../components/JobProgress'
import { Modal } from '../components/Modal'
import { formatBytes, formatClock, formatDateTime, deviceChannelLabel } from '../lib/format'
import {
  canBeginInstall,
  installSelectionPath,
  type InstallSelection
} from '../lib/install-selection'
import { pushDropConsumer } from '../lib/drop-router'
import { isJobBusy } from '../lib/job-status'
import type { IosDevice } from '@shared/types'

function connectionIcon(connection: IosDevice['connection']): React.ReactNode {
  if (connection === 'Network') return <Wifi size={13} />
  if (connection === 'USB') return <Usb size={13} />
  return <Link2 size={13} />
}

function channelSummary(device: IosDevice): {
  label: string
  icon: React.ReactNode
  variant: 'success' | 'info' | 'outline'
} {
  const channels =
    device.channels && device.channels.length > 0 ? device.channels : [device.connection]
  const usb = channels.includes('USB')
  const wifi = channels.includes('Network')
  if (usb) {
    return { label: deviceChannelLabel(device), icon: <Usb size={13} />, variant: 'success' }
  }
  if (wifi) {
    return { label: deviceChannelLabel(device), icon: <Wifi size={13} />, variant: 'info' }
  }
  return { label: '未知连接', icon: connectionIcon('unknown'), variant: 'outline' }
}

export function DevicesPage(): React.JSX.Element {
  const {
    devices,
    devicesError,
    devicesScannedAt,
    devicesStale,
    devicesChannelOk,
    loading,
    refreshDevices,
    refreshPairing,
    pairing,
    setRoute,
    activeJob,
    jobLogs,
    pair,
    enableWifi,
    startInstall,
    cancelActiveJob,
    clearJob,
    pushToast
  } = useStudio()

  const [installTarget, setInstallTarget] = useState<IosDevice | null>(null)
  const [installSelection, setInstallSelection] = useState<InstallSelection>({ status: 'empty' })
  const [installError, setInstallError] = useState<string | null>(null)
  const [installJobId, setInstallJobId] = useState<string | null>(null)
  const [installSubmitting, setInstallSubmitting] = useState(false)
  const installRequestId = useRef(0)
  const installSubmittingRef = useRef(false)

  const installInfo = installSelection.status === 'ready' ? installSelection.info : null
  const installIpaLoading = installSelection.status === 'loading'
  const installSelectionError =
    installSelection.status === 'failed' ? installSelection.error : null
  const installTargetOnline = Boolean(
    installTarget &&
      devices.some(
        (device) => device.udid.toLowerCase() === installTarget.udid.toLowerCase()
      )
  )

  const usbmuxDown = devicesChannelOk === false
  const initialScan = loading.devices && devicesScannedAt === null
  const installJob =
    activeJob && activeJob.kind === 'install' && activeJob.jobId === installJobId ? activeJob : null
  const inlineJob =
    activeJob && (activeJob.kind === 'pair' || activeJob.kind === 'wifi' || (activeJob.kind === 'install' && !installTarget))
      ? activeJob
      : null

  const pairingByUdid = useMemo(() => {
    const map = new Map<string, (typeof pairing)[number]>()
    for (const record of pairing) {
      if (record.kind === 'classic') map.set(record.udid.toLowerCase(), record)
    }
    return map
  }, [pairing])

  const openInstall = (device: IosDevice): void => {
    if (isJobBusy(activeJob?.status)) {
      pushToast('warning', '当前有任务正在执行', '请等待任务完成或取消后再开始新的安装')
      return
    }
    setInstallTarget(device)
    setInstallError(null)
    setInstallJobId(null)
    const lastOutput = activeJob?.kind === 'sign' ? activeJob.result?.outputPath : undefined
    const currentPath = installSelectionPath(installSelection)
    if (lastOutput && lastOutput !== currentPath) {
      void inspectInstallIpa(lastOutput)
    }
  }

  const closeInstall = (): void => {
    if (isJobBusy(installJob?.status)) return
    // A pending inspection must not populate the dialog after it was closed.
    installRequestId.current += 1
    if (installSelection.status === 'loading') setInstallSelection({ status: 'empty' })
    setInstallTarget(null)
    setInstallJobId(null)
    setInstallError(null)
  }

  const inspectInstallIpa = React.useCallback(async (path: string): Promise<void> => {
    const requestId = installRequestId.current + 1
    installRequestId.current = requestId
    setInstallSelection({ status: 'loading', requestId, path })
    setInstallError(null)
    try {
      const info = await window.studio.ipa.inspect(path)
      if (installRequestId.current !== requestId) return
      setInstallSelection({ status: 'ready', requestId, info })
    } catch (err) {
      if (installRequestId.current !== requestId) return
      const error = err instanceof Error ? err.message : String(err)
      setInstallSelection({ status: 'failed', requestId, path, error })
    }
  }, [])

  // While the dialog is open it consumes drops first, so a native drop never jumps pages.
  useEffect(() => {
    if (!installTarget) return
    return pushDropConsumer({
      id: 'install-dialog',
      handle: (paths) => {
        const ipas = paths.filter((path) => path.toLowerCase().endsWith('.ipa'))
        if (isJobBusy(installJob?.status) || installSubmittingRef.current) {
          pushToast('warning', '安装进行中', '任务执行期间不能替换安装包')
          return true
        }
        if (ipas.length === 0) {
          pushToast('warning', '安装弹窗只接受 IPA', '证书与配对文件请在各自页面导入')
          return true
        }
        void inspectInstallIpa(ipas[0])
        if (ipas.length > 1) {
          pushToast('info', '仅使用第一个 IPA', `另外 ${ipas.length - 1} 个文件未处理`)
        }
        return true
      }
    })
  }, [inspectInstallIpa, installJob?.status, installTarget, pushToast])

  const pickInstallIpa = async (): Promise<void> => {
    const path = await window.studio.ipa.pick()
    if (path) await inspectInstallIpa(path)
  }

  const beginInstall = async (): Promise<void> => {
    if (!installTarget) {
      setInstallError('请先选择目标设备')
      return
    }
    const path = installSelectionPath(installSelection)
    if (!path) {
      setInstallError(
        installSelectionError ?? '请先选择并成功解析要安装的 IPA'
      )
      return
    }
    if (installSubmittingRef.current || isJobBusy(installJob?.status)) return
    const current = devices.find(
      (device) => device.udid.toLowerCase() === installTarget.udid.toLowerCase()
    )
    if (!current) {
      setInstallError('目标设备已断开，请刷新设备列表后重试')
      return
    }

    installSubmittingRef.current = true
    setInstallSubmitting(true)
    setInstallError(null)
    try {
      const job = await startInstall({
        ipaPath: path,
        udid: current.udid,
        connection: current.connection,
        productVersion: current.productVersion
      })
      if (job) {
        setInstallJobId(job.jobId)
      } else {
        setInstallError('安装任务启动失败')
      }
    } finally {
      installSubmittingRef.current = false
      setInstallSubmitting(false)
    }
  }

  const handlePair = async (device: IosDevice): Promise<void> => {
    await pair(device.udid, device.connection)
  }

  const handleWifi = async (device: IosDevice): Promise<void> => {
    await enableWifi(device.udid, device.connection)
  }

  const remotePairingByUdid = useMemo(() => {
    const map = new Map<string, (typeof pairing)[number]>()
    for (const record of pairing) {
      if (record.kind === 'remote' && !map.has(record.udid.toLowerCase())) {
        map.set(record.udid.toLowerCase(), record)
      }
    }
    return map
  }, [pairing])

  const exportPair = async (
    udid: string,
    kind?: 'classic' | 'remote'
  ): Promise<void> => {
    try {
      const destination = await window.studio.pairing.exportRecord(udid, kind)
      if (destination) pushToast('success', '配对文件已导出', destination)
    } catch (err) {
      pushToast('error', '导出配对文件失败', err instanceof Error ? err.message : String(err))
    }
  }

  const backupPair = async (udid: string): Promise<void> => {
    try {
      await window.studio.pairing.backup(udid)
      pushToast('success', '配对文件已保存到配对库')
      await refreshPairing()
    } catch (err) {
      pushToast('error', '保存配对文件失败', err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="page">
      <PageHeader
        kicker="DEVICES"
        title="设备"
        description="管理 USB / Wi-Fi 设备，配对并安装已签名的 IPA。"
        actions={
          <>
            <Button variant="ghost" icon={<KeyRound size={16} />} onClick={() => setRoute('pairing')}>
              配对文件
            </Button>
            <Button
              variant="subtle"
              icon={<RefreshCw size={16} className={loading.devices ? 'spin' : ''} />}
              onClick={() => void refreshDevices(false, true)}
              loading={loading.devices}
            >
              刷新
            </Button>
          </>
        }
      />

      {usbmuxDown ? (
        <div className="banner banner-danger">
          <AlertTriangle size={18} />
          <div>
            <div className="banner-title">设备通道不可用</div>
            <div className="banner-text">
              {devicesError ?? '无法通过 USB / Wi-Fi 获取设备列表。'}
            </div>
            <div className="banner-hint">
              请确认已安装 Apple 移动设备支持；macOS 自带 usbmuxd，可尝试重新插拔数据线。
            </div>
          </div>
          <Button size="sm" variant="subtle" onClick={() => setRoute('settings')}>
            查看诊断
          </Button>
        </div>
      ) : devicesError ? (
        <div className="banner banner-warn">
          <AlertTriangle size={18} />
          <div>
            <div className="banner-title">设备列表可能不完整</div>
            <div className="banner-text">{devicesError}</div>
            {devicesStale ? (
              <div className="banner-hint">
                以下为上次成功扫描的结果（{formatClock(devicesScannedAt)}），连接状态可能已变化。
              </div>
            ) : null}
          </div>
        </div>
      ) : devicesStale ? (
        <div className="banner banner-warn">
          <AlertTriangle size={18} />
          <div>
            <div className="banner-title">显示的是上次扫描结果</div>
            <div className="banner-text">
              最近一次刷新失败，列表更新于 {formatClock(devicesScannedAt)}。
            </div>
          </div>
        </div>
      ) : null}

      {inlineJob ? (
        <JobProgress
          job={inlineJob}
          logs={jobLogs}
          onCancel={() => void cancelActiveJob()}
          onDismiss={clearJob}
        />
      ) : null}

      {devices.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={initialScan ? <Spinner /> : <Smartphone size={34} />}
            title={
              initialScan
                ? '正在扫描设备'
                : usbmuxDown
                  ? '设备通道不可用'
                  : '还没有发现设备'
            }
            description={
              initialScan
                ? '正在通过 USB 与 Bonjour 查找设备，这通常只需要几秒。'
                : usbmuxDown
                  ? (devicesError ??
                    '无法通过 USB / Wi-Fi 获取设备列表，请检查设备驱动或到设置页查看诊断。')
                  : `上次扫描于 ${formatClock(devicesScannedAt)}。用数据线连接 iPhone / iPad 并解锁，或在设备上开启 Wi-Fi 同步，让设备与电脑处于同一局域网。`
            }
            actions={
              <>
                <Button
                  variant="primary"
                  icon={<RefreshCw size={16} />}
                  onClick={() => void refreshDevices(false, true)}
                  loading={loading.devices}
                >
                  重新扫描
                </Button>
                <Button variant="ghost" icon={<KeyRound size={16} />} onClick={() => setRoute('pairing')}>
                  导入配对文件
                </Button>
              </>
            }
          />
          {!initialScan && !usbmuxDown ? (
            <div className="device-steps">
              <div className="device-step">
                <span className="device-step-num">1</span>
                <div>
                  <div className="device-step-title">USB 连接并信任</div>
                  <div className="device-step-text">插入数据线，在设备上点击“信任此电脑”。</div>
                </div>
              </div>
              <div className="device-step">
                <span className="device-step-num">2</span>
                <div>
                  <div className="device-step-title">配对设备</div>
                  <div className="device-step-text">在设备卡片上点击“配对”，配对文件会自动保存。</div>
                </div>
              </div>
              <div className="device-step">
                <span className="device-step-num">3</span>
                <div>
                  <div className="device-step-title">开启无线安装</div>
                  <div className="device-step-text">点击“开启无线”后拔掉数据线，即可通过 Wi-Fi 安装。</div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <>
          <div className="device-grid">
            {devices.map((device) => {
              const record = pairingByUdid.get(device.udid.toLowerCase())
              const remoteRecord = remotePairingByUdid.get(device.udid.toLowerCase())
              const channel = channelSummary(device)
              return (
                <section key={device.udid} className="card device-card">
                  <div className="device-card-head">
                    <div className="device-card-title">
                      <DeviceGlyph deviceClass={device.deviceClass} size={24} />
                      <div>
                        <h3>{device.name}</h3>
                        <p>
                          {device.modelName} · iOS {device.productVersion || '—'}
                          {device.buildVersion ? ` (${device.buildVersion})` : ''}
                        </p>
                      </div>
                    </div>
                    <Badge variant={channel.variant} icon={channel.icon}>
                      {channel.label}
                    </Badge>
                  </div>

                  <div className="device-udid">
                    <span className="udid-label">UDID</span>
                    <code title={device.udid}>{device.udid}</code>
                    <CopyButton value={device.udid} />
                  </div>

                  <div className="device-badges">
                    <span className="muted-small">最后发现 {formatClock(device.lastSeenAt)}</span>
                    {record ? (
                      <Badge variant={record.backedUp ? 'success' : 'outline'} icon={<ShieldCheck size={13} />}>
                        {record.backedUp ? '配对文件已保存' : '已配对'}
                      </Badge>
                    ) : null}
                    {remoteRecord ? (
                      <Badge variant="warning" icon={<KeyRound size={13} />}>
                        iOS 26 配对文件
                      </Badge>
                    ) : null}
                    {!record && !remoteRecord ? (
                      <Badge variant="warning" icon={<KeyRound size={13} />}>
                        未发现配对文件
                      </Badge>
                    ) : null}
                    {record || remoteRecord ? (
                      <span className="muted-small">
                        更新于 {formatDateTime((record ?? remoteRecord)!.modifiedAt)}
                      </span>
                    ) : null}
                  </div>

                  <div className="device-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Download size={15} />}
                      onClick={() => openInstall(device)}
                      disabled={isJobBusy(activeJob?.status)}
                      title={
                        isJobBusy(activeJob?.status)
                          ? '当前有任务正在执行'
                          : '选择已签名的 IPA 安装到该设备'
                      }
                    >
                      安装 IPA
                    </Button>
                    <Button
                      variant="subtle"
                      size="sm"
                      icon={<KeyRound size={15} />}
                      onClick={() => void handlePair(device)}
                      disabled={device.connection !== 'USB' || Boolean(record)}
                      title={
                        record
                          ? '该设备已有配对记录'
                          : device.connection !== 'USB'
                            ? '请先用 USB 数据线连接设备'
                            : '与设备配对'
                      }
                    >
                      {record ? '已配对' : '配对'}
                    </Button>
                    <Button
                      variant="subtle"
                      size="sm"
                      icon={<Wifi size={15} />}
                      onClick={() => void handleWifi(device)}
                      disabled={device.connection !== 'USB'}
                      title={device.connection === 'USB' ? '开启无线连接' : '请先用 USB 数据线连接设备'}
                    >
                      开启无线
                    </Button>
                    {record || remoteRecord ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<FolderOpen size={15} />}
                          onClick={() => void exportPair(device.udid, record ? 'classic' : 'remote')}
                        >
                          导出配对
                        </Button>
                        {record && !record.backedUp ? (
                          <Button size="sm" variant="ghost" onClick={() => void backupPair(device.udid)}>
                            保存到配对库
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                    {device.connection !== 'USB' ? (
                      <div className="device-action-hint">配对和开启无线需要先用 USB 数据线连接设备。</div>
                    ) : null}
                  </div>
                </section>
              )
            })}
          </div>

          <div className="hint-panel">
            <div className="hint-icon">
              <Wifi size={18} />
            </div>
            <div>
              <div className="hint-title">iOS 17+ 无线安装</div>
              <div className="hint-text">
                先用 USB 完成配对并点击「开启无线」，然后拔掉数据线并确保设备与电脑在同一 Wi-Fi。安装时应用会自动尝试
                Wi-Fi 直连、macOS 原生隧道和流式安装等通道。
              </div>
            </div>
          </div>
        </>
      )}

      <Modal
        open={Boolean(installTarget)}
        title={installTarget ? `安装 IPA 到 ${installTarget.name}` : '安装 IPA'}
        description={
          installTarget
            ? `${installTarget.modelName} · iOS ${installTarget.productVersion || '—'} · ${
                installTarget.connection === 'Network' ? 'Wi-Fi' : 'USB'
              }`
            : undefined
        }
        onClose={closeInstall}
        width={660}
        dismissible={installJob?.status !== 'running'}
        footer={
          <>
            <Button variant="ghost" onClick={closeInstall} disabled={isJobBusy(installJob?.status)}>
              关闭
            </Button>
            {isJobBusy(installJob?.status) ? (
              <Button variant="ghost" onClick={() => void cancelActiveJob()}>
                取消安装
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={<Download size={16} />}
                onClick={() => void beginInstall()}
                disabled={
                  !canBeginInstall(installSelection, installTargetOnline, installSubmitting)
                }
              >
                {installJob ? '重新安装' : '开始安装'}
              </Button>
            )}
          </>
        }
      >
        {installJob ? (
          <JobProgress
            job={installJob}
            logs={jobLogs}
            onCancel={() => void cancelActiveJob()}
            onDismiss={() => {
              setInstallJobId(null)
              setInstallTarget(null)
            }}
          />
        ) : (
          <div className="install-form">
            <DropZone
              accept={['ipa']}
              onPaths={(paths) => {
                if (paths[0]) void inspectInstallIpa(paths[0])
              }}
              onClick={() => void pickInstallIpa()}
              className="install-drop"
            >
              {installIpaLoading ? (
                <div className="install-loading">
                  <Spinner />
                  <span>正在解析 IPA…</span>
                </div>
              ) : installInfo ? (
                <div className="install-file">
                  <AppIcon src={installInfo.iconDataUrl} name={installInfo.name} size={52} />
                  <div className="install-file-copy">
                    <div className="install-file-name">{installInfo.name}</div>
                    <div className="install-file-meta">
                      {installInfo.bundleId} · {installInfo.version} · {formatBytes(installInfo.size)}
                    </div>
                    <div className="install-file-path" title={installInfo.path}>
                      {installInfo.path}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="install-placeholder">
                  <FolderOpen size={26} />
                  <div>
                    <div className="install-placeholder-title">拖入已签名的 IPA</div>
                    <div className="install-placeholder-sub">或点击选择文件</div>
                  </div>
                </div>
              )}
            </DropZone>

            {installInfo ? (
              <Field label="安装包" hint="请确认该 IPA 已使用有效的证书与描述文件签名">
                <div className="readonly-box mono">{installInfo.fileName}</div>
              </Field>
            ) : null}

            {installTarget && !installTargetOnline ? (
              <div className="inline-warning">
                <AlertTriangle size={14} />
                目标设备已断开，请刷新设备列表后重试。
              </div>
            ) : null}

            {installSelectionError || installError ? (
              <div className="inline-warning">
                <AlertTriangle size={14} />
                {installSelectionError ?? installError}
              </div>
            ) : (
              <div className="install-note">
                <ShieldCheck size={15} />
                安装过程会自动尝试 USB / Wi-Fi / 流式通道；iOS 17+ 需要设备已配对并开启无线连接。
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}
