import React, { useEffect } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCog,
  FolderOpen,
  HardDrive,
  Info,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sun,
  Terminal,
  XCircle
} from 'lucide-react'
import { useStudio } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, Field, Segmented, Switch } from '../components/ui'
import { CopyButton } from '../components/CopyButton'
import { formatClock } from '../lib/format'
import { buildDiagnostics } from '../lib/diagnostics'

export function SettingsPage(): React.JSX.Element {
  const {
    settings,
    meta,
    env,
    loading,
    updateSettings,
    refreshEnv,
    devices,
    devicesError,
    devicesScannedAt,
    devicesStale,
    devicesChannelOk,
    pairing,
    refreshDevices,
    activeJob,
    jobLogs,
    pushToast
  } = useStudio()

  const theme = settings?.theme ?? 'dark'

  useEffect(() => {
    if (!env && !loading.env) void refreshEnv()
  }, [env, loading.env, refreshEnv])

  const pairedUdids = new Set(pairing.map((record) => record.udid.toLowerCase()))
  const verifiedDevices = devices.filter((device) => pairedUdids.has(device.udid.toLowerCase()))
  const usbCount = devices.filter((device) => device.channels.includes('USB')).length
  const wifiCount = devices.filter((device) => device.channels.includes('Network')).length
  const classicCount = pairing.filter((record) => record.kind === 'classic').length
  const remoteCount = pairing.filter((record) => record.kind === 'remote').length
  const channelDetail =
    devicesChannelOk === null
      ? '尚未完成首次扫描'
      : devicesChannelOk
        ? devicesError
          ? `USB / Wi-Fi 通道异常：${devicesError}`
          : 'usbmuxd 运行正常'
        : (devicesError ?? 'usbmuxd 不可用')
  const discoveryDetail =
    devices.length > 0
      ? `${devices.length} 台（USB ${usbCount} · Wi-Fi ${wifiCount}）· 最近扫描 ${formatClock(devicesScannedAt)}`
      : devicesScannedAt
        ? `暂未发现设备 · 最近扫描 ${formatClock(devicesScannedAt)}`
        : '正在扫描…'

  const buildDiagnosticsText = (): string =>
    buildDiagnostics({
      meta,
      env,
      settings,
      devices,
      pairing,
      job: activeJob,
      logs: jobLogs
    })

  const copyDiagnostics = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(buildDiagnosticsText())
      pushToast('success', '诊断信息已复制', '密码、完整 UDID 与个人路径已脱敏')
    } catch (err) {
      pushToast(
        'error',
        '复制诊断信息失败',
        err instanceof Error ? err.message : String(err)
      )
    }
  }

  const exportDiagnostics = async (): Promise<void> => {
    try {
      const path = await window.studio.diagnostics.export(buildDiagnosticsText())
      if (path) pushToast('success', '诊断信息已导出', path)
    } catch (err) {
      pushToast(
        'error',
        '导出诊断信息失败',
        err instanceof Error ? err.message : String(err)
      )
    }
  }

  const chooseOutputDir = async (): Promise<void> => {
    const dir = await window.studio.dialog.pickDirectory()
    if (dir) await updateSettings({ outputDir: dir })
  }

  const chooseBinary = async (kind: 'zsign' | 'backend', path: string): Promise<void> => {
    if (!path) return
    const saved = await updateSettings(
      kind === 'zsign' ? { zsignPath: path } : { backendPath: path }
    )
    if (!saved) return
    await refreshEnv()
    pushToast('success', kind === 'zsign' ? '已更新 zsign 路径' : '已更新设备后端路径')
  }

  const pickBinary = async (kind: 'zsign' | 'backend'): Promise<void> => {
    const path = await window.studio.dialog.pickFile({
      title: kind === 'zsign' ? '选择 zsign 可执行文件' : '选择 pymobiledevice3 可执行文件'
    })
    if (path) await chooseBinary(kind, path)
  }

  const resetBinary = async (kind: 'zsign' | 'backend'): Promise<void> => {
    const saved = await updateSettings(kind === 'zsign' ? { zsignPath: '' } : { backendPath: '' })
    if (!saved) return
    await refreshEnv()
  }

  const reveal = async (path?: string): Promise<void> => {
    if (!path) return
    try {
      await window.studio.ipa.reveal(path)
    } catch (err) {
      pushToast('error', '无法打开路径', err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="page settings-page">
      <PageHeader
        kicker="SETTINGS"
        title="设置"
        description="外观、输出位置、二进制路径与环境诊断。"
        actions={
          <Button
            variant="subtle"
            icon={<RefreshCw size={16} className={loading.env ? 'spin' : ''} />}
            onClick={() => void refreshEnv()}
            loading={loading.env}
          >
            重新检测
          </Button>
        }
      />

      <div className="settings-grid">
        <div className="settings-main">
          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>外观</h2>
                <p>选择应用主题，浅色模式为默认。</p>
              </div>
              <span className="settings-icon">
                <Sun size={18} />
              </span>
            </div>
            <Segmented
              value={theme}
              onChange={(value) => void updateSettings({ theme: value })}
              options={[
                { value: 'dark', label: '深色', icon: <Moon size={14} /> },
                { value: 'light', label: '浅色', icon: <Sun size={14} /> },
                { value: 'system', label: '跟随系统', icon: <Monitor size={14} /> }
              ]}
            />
          </section>

          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>签名与安装</h2>
                <p>默认工作流行为。</p>
              </div>
              <span className="settings-icon settings-icon-green">
                <FileCog size={18} />
              </span>
            </div>
            <div className="settings-switches">
              <Switch
                label="默认签名后安装"
                description="在签名页自动打开“签名后立即安装”"
                checked={settings?.autoInstallAfterSign ?? false}
                onChange={(value) => void updateSettings({ autoInstallAfterSign: value })}
              />
              <Switch
                label="完成后显示输出文件"
                description="签名成功后自动在文件管理器中定位 IPA"
                checked={settings?.openOutputAfterSign ?? false}
                onChange={(value) => void updateSettings({ openOutputAfterSign: value })}
              />
            </div>
          </section>

          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>输出位置</h2>
                <p>签名后的 IPA 默认保存目录。</p>
              </div>
              <span className="settings-icon">
                <FolderOpen size={18} />
              </span>
            </div>
            <Field label="默认输出目录">
              <div className="input-row">
                <input className="input mono" value={settings?.outputDir ?? ''} readOnly />
                <Button variant="subtle" onClick={() => void chooseOutputDir()}>
                  选择
                </Button>
                <Button variant="ghost" icon={<FolderOpen size={15} />} onClick={() => void reveal(settings?.outputDir)}>
                  打开
                </Button>
              </div>
            </Field>
          </section>

          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>二进制路径</h2>
                <p>默认使用应用内置版本；排查问题时可以指定外部版本。</p>
              </div>
              <span className="settings-icon">
                <HardDrive size={18} />
              </span>
            </div>

            <Field
              label="zsign 签名引擎"
              hint={settings?.zsignPath ? '当前使用自定义路径' : '当前使用应用内置 zsign'}
            >
              <div className="input-row">
                <input
                  className="input mono"
                  value={settings?.zsignPath ?? ''}
                  placeholder="内置 zsign"
                  readOnly
                />
                <Button variant="subtle" onClick={() => void pickBinary('zsign')}>
                  指定
                </Button>
                {settings?.zsignPath ? (
                  <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => void resetBinary('zsign')}>
                    重置
                  </Button>
                ) : null}
              </div>
            </Field>

            <Field
              label="pymobiledevice3 设备后端"
              hint={settings?.backendPath ? '当前使用自定义路径' : '当前使用应用内置 pymobiledevice3'}
            >
              <div className="input-row">
                <input
                  className="input mono"
                  value={settings?.backendPath ?? ''}
                  placeholder="内置 pymobiledevice3"
                  readOnly
                />
                <Button variant="subtle" onClick={() => void pickBinary('backend')}>
                  指定
                </Button>
                {settings?.backendPath ? (
                  <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => void resetBinary('backend')}>
                    重置
                  </Button>
                ) : null}
              </div>
            </Field>
          </section>

          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>环境诊断</h2>
                <p>签名引擎、设备后端与 USB / Wi-Fi 通道状态。</p>
              </div>
              <span className="settings-icon settings-icon-green">
                <Terminal size={18} />
              </span>
            </div>

            {env ? (
              <div className="env-list">
                {env.items.map((item) => (
                  <div key={item.key} className="env-item">
                    <span className={item.ok ? 'env-status env-ok' : 'env-status env-bad'}>
                      {item.ok ? <CheckCircle2 size={17} /> : <XCircle size={17} />}
                    </span>
                    <div className="env-copy">
                      <div className="env-label-row">
                        <span className="env-label">{item.label}</span>
                        <Badge variant={item.ok ? 'success' : 'danger'}>{item.ok ? '正常' : '不可用'}</Badge>
                      </div>
                      <div className="env-detail mono">{item.detail}</div>
                      {item.hint ? (
                        <div className={item.ok ? 'env-hint' : 'env-hint env-hint-warn'}>
                          {!item.ok ? <AlertTriangle size={13} /> : <Info size={13} />}
                          {item.hint}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="env-loading">正在检测环境…</div>
            )}
          </section>

          <section className="card settings-card">
            <div className="settings-head">
              <div>
                <h2>设备与配对</h2>
                <p>与设备页共用同一次归一化扫描结果。</p>
              </div>
              <span className="settings-icon settings-icon-green">
                <Smartphone size={18} />
              </span>
            </div>
            <div className="env-list">
              <div className="env-item">
                <span
                  className={
                    devicesChannelOk === false ? 'env-status env-bad' : 'env-status env-ok'
                  }
                >
                  {devicesChannelOk === false ? <XCircle size={17} /> : <CheckCircle2 size={17} />}
                </span>
                <div className="env-copy">
                  <div className="env-label-row">
                    <span className="env-label">USB / Wi-Fi 通道</span>
                    <Badge variant={devicesChannelOk === false ? 'danger' : 'success'}>
                      {devicesChannelOk === false ? '不可用' : '正常'}
                    </Badge>
                  </div>
                  <div className="env-detail mono">{channelDetail}</div>
                </div>
              </div>
              <div className="env-item">
                <span className={devices.length > 0 ? 'env-status env-ok' : 'env-status env-bad'}>
                  {devices.length > 0 ? <CheckCircle2 size={17} /> : <Info size={17} />}
                </span>
                <div className="env-copy">
                  <div className="env-label-row">
                    <span className="env-label">发现设备</span>
                    <Badge variant={devices.length > 0 ? 'success' : 'outline'}>
                      {devices.length} 台
                    </Badge>
                  </div>
                  <div className="env-detail mono">{discoveryDetail}</div>
                  {devicesStale ? (
                    <div className="env-hint env-hint-warn">
                      <AlertTriangle size={13} />
                      最近一次刷新失败，以上为上次成功扫描的结果。
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="env-item">
                <span className={pairing.length > 0 ? 'env-status env-ok' : 'env-status env-bad'}>
                  {pairing.length > 0 ? <CheckCircle2 size={17} /> : <Info size={17} />}
                </span>
                <div className="env-copy">
                  <div className="env-label-row">
                    <span className="env-label">配对记录</span>
                    <Badge variant={pairing.length > 0 ? 'success' : 'outline'}>
                      {pairing.length} 条
                    </Badge>
                  </div>
                  <div className="env-detail mono">
                    {pairing.length > 0
                      ? `本机记录 ${classicCount} · iOS 26 记录 ${remoteCount}`
                      : '尚未导入或保存配对文件'}
                  </div>
                </div>
              </div>
              <div className="env-item">
                <span
                  className={verifiedDevices.length > 0 ? 'env-status env-ok' : 'env-status env-bad'}
                >
                  {verifiedDevices.length > 0 ? (
                    <CheckCircle2 size={17} />
                  ) : (
                    <Info size={17} />
                  )}
                </span>
                <div className="env-copy">
                  <div className="env-label-row">
                    <span className="env-label">通道已验证</span>
                    <Badge variant={verifiedDevices.length > 0 ? 'success' : 'outline'}>
                      {verifiedDevices.length} 台
                    </Badge>
                  </div>
                  <div className="env-detail mono">
                    {verifiedDevices.length > 0
                      ? '这些设备当前在线且已有配对记录'
                      : '在线设备有配对记录后，可确认 USB / Wi-Fi 通道可用'}
                  </div>
                </div>
              </div>
            </div>
            <div className="settings-inline-actions">
              <Button
                size="sm"
                variant="subtle"
                icon={<RefreshCw size={14} className={loading.devices ? 'spin' : ''} />}
                onClick={() => void refreshDevices(false, true)}
                loading={loading.devices}
              >
                重新扫描设备
              </Button>
            </div>
          </section>
        </div>

        <aside className="settings-side">
          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>数据目录</h2>
                <p>证书、配对文件与日志</p>
              </div>
            </div>
            <div className="path-list">
              <div className="path-item">
                <div className="path-label">应用数据</div>
                <div className="path-value mono" title={env?.dataDir}>
                  {env?.dataDir ?? '—'}
                </div>
                <div className="path-actions">
                  <CopyButton value={env?.dataDir ?? ''} label="复制" />
                  <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => void reveal(env?.dataDir)}>
                    打开
                  </Button>
                </div>
              </div>
              <div className="path-item">
                <div className="path-label">配对记录目录</div>
                <div className="path-value mono" title={env?.pairingHome}>
                  {env?.pairingHome ?? '—'}
                </div>
                <div className="path-actions">
                  <CopyButton value={env?.pairingHome ?? ''} label="复制" />
                  <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => void reveal(env?.pairingHome)}>
                    打开
                  </Button>
                </div>
              </div>
              <div className="path-item">
                <div className="path-label">诊断日志</div>
                <div className="path-value">仅保留本次会话，不会自动写入磁盘。</div>
                <div className="path-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Copy size={14} />}
                    onClick={() => void copyDiagnostics()}
                  >
                    复制诊断
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Download size={14} />}
                    onClick={() => void exportDiagnostics()}
                  >
                    导出
                  </Button>
                </div>
              </div>
            </div>
          </section>

          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>关于</h2>
                <p>ZSign Studio</p>
              </div>
              <Info size={18} />
            </div>
            <div className="about-list">
              <div className="summary-row">
                <span>版本</span>
                <strong>{meta?.version ?? '1.0.0'}</strong>
              </div>
              <div className="summary-row">
                <span>平台</span>
                <strong>
                  {meta?.platform ?? '—'} · {meta?.arch ?? '—'}
                </strong>
              </div>
              <div className="summary-row">
                <span>运行方式</span>
                <strong>{meta?.isPackaged ? '已打包' : '开发模式'}</strong>
              </div>
            </div>
            <div className="about-links">
              <button className="link-row" onClick={() => void window.studio.shell.openExternal('https://github.com/zhlynn/zsign')}>
                <span>zsign 签名引擎</span>
                <ExternalLink size={14} />
              </button>
              <button className="link-row" onClick={() => void window.studio.shell.openExternal('https://github.com/doronz88/pymobiledevice3')}>
                <span>pymobiledevice3 设备后端</span>
                <ExternalLink size={14} />
              </button>
            </div>
            <p className="about-note">
              本工具仅用于自有设备、越狱设备与合法测试场景。请遵守 Apple 开发者协议与当地法律。
            </p>
          </section>

          <div className="settings-side-note">
            <Info size={15} />
            <span>
              Windows 需要安装 Apple Devices 或 iTunes 提供 usbmuxd；Linux 需要安装 usbmuxd。macOS 自带相关组件。
            </span>
          </div>
        </aside>
      </div>
    </div>
  )
}
