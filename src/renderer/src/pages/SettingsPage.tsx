import React, { useRef } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileCog,
  FolderOpen,
  HardDrive,
  Info,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  Terminal,
  XCircle
} from 'lucide-react'
import { useStudio } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, Field, Segmented, Switch } from '../components/ui'
import { CopyButton } from '../components/CopyButton'

export function SettingsPage(): React.JSX.Element {
  const {
    settings,
    meta,
    env,
    loading,
    updateSettings,
    refreshEnv,
    pushToast
  } = useStudio()

  const zsignInput = useRef<HTMLInputElement>(null)
  const backendInput = useRef<HTMLInputElement>(null)

  const theme = settings?.theme ?? 'dark'

  const chooseOutputDir = async (): Promise<void> => {
    const dir = await window.studio.dialog.pickDirectory()
    if (dir) await updateSettings({ outputDir: dir })
  }

  const chooseBinary = async (kind: 'zsign' | 'backend', path: string): Promise<void> => {
    if (!path) return
    await updateSettings(kind === 'zsign' ? { zsignPath: path } : { backendPath: path })
    await refreshEnv()
    pushToast('success', kind === 'zsign' ? '已更新 zsign 路径' : '已更新设备后端路径')
  }

  const resetBinary = async (kind: 'zsign' | 'backend'): Promise<void> => {
    await updateSettings(kind === 'zsign' ? { zsignPath: undefined } : { backendPath: undefined })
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
                <Button variant="subtle" onClick={() => zsignInput.current?.click()}>
                  指定
                </Button>
                {settings?.zsignPath ? (
                  <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => void resetBinary('zsign')}>
                    重置
                  </Button>
                ) : null}
              </div>
              <input
                ref={zsignInput}
                type="file"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void chooseBinary('zsign', window.studio.getPathForFile(file))
                  event.target.value = ''
                }}
              />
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
                <Button variant="subtle" onClick={() => backendInput.current?.click()}>
                  指定
                </Button>
                {settings?.backendPath ? (
                  <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => void resetBinary('backend')}>
                    重置
                  </Button>
                ) : null}
              </div>
              <input
                ref={backendInput}
                type="file"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void chooseBinary('backend', window.studio.getPathForFile(file))
                  event.target.value = ''
                }}
              />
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
                <div className="path-label">运行日志</div>
                <div className="path-value mono" title={env?.logFile}>
                  {env?.logFile ?? '—'}
                </div>
                <div className="path-actions">
                  <CopyButton value={env?.logFile ?? ''} label="复制" />
                  <Button size="sm" variant="ghost" icon={<Terminal size={14} />} onClick={() => void reveal(env?.logFile)}>
                    打开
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
