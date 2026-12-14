import React, { useState } from 'react'
import {
  Download,
  FolderOpen,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi
} from 'lucide-react'
import { useStudio } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, EmptyState } from '../components/ui'
import { CopyButton } from '../components/CopyButton'
import { DropZone } from '../components/DropZone'
import { ConfirmDialog } from '../components/Modal'
import { formatBytes, formatDateTime, shortUdid } from '../lib/format'
import type { PairingImportPreview, PairingRecordFile } from '@shared/types'

export function PairingPage(): React.JSX.Element {
  const { pairing, devices, loading, refreshPairing, refreshDevices, pushToast } = useStudio()
  const [removeTarget, setRemoveTarget] = useState<PairingRecordFile | null>(null)
  const [removing, setRemoving] = useState(false)
  const [importConflict, setImportConflict] = useState<{
    path: string
    hint?: string
    preview: PairingImportPreview
  } | null>(null)
  const [importing, setImporting] = useState(false)

  const deviceHint = (): string | undefined => {
    const usbDevices = devices.filter((device) => device.connection === 'USB')
    if (devices.length === 1) return devices[0].udid
    if (usbDevices.length === 1) return usbDevices[0].udid
    return undefined
  }

  const runImport = async (
    path: string,
    hint: string | undefined,
    overwrite: boolean
  ): Promise<void> => {
    const record = await window.studio.pairing.importFile(path, hint, overwrite)
    await refreshPairing()
    await refreshDevices()
    if (record.kind === 'remote' && record.udid === record.remoteId) {
      pushToast(
        'warning',
        'iOS 26 配对文件已导入，但未关联设备',
        '请连接单台设备后重新导入，或将文件重命名为 remote_<设备UDID>.plist'
      )
    } else {
      pushToast(
        'success',
        record.kind === 'remote' ? 'iOS 26 配对文件已导入' : '配对文件已导入',
        shortUdid(record.udid)
      )
    }
  }

  const importFile = async (path: string): Promise<void> => {
    try {
      const hint = deviceHint()
      const preview = await window.studio.pairing.previewImport(path, hint)
      if (preview.existing && preview.identical) {
        pushToast('info', '配对记录已存在', '内容相同，已跳过导入')
        return
      }
      if (preview.existing) {
        setImportConflict({ path, hint, preview })
        return
      }
      await runImport(path, hint, false)
      if (preview.suggestedBinding) {
        pushToast('info', '已按当前唯一设备关联', shortUdid(preview.key))
      }
    } catch (err) {
      pushToast('error', '导入配对文件失败', err instanceof Error ? err.message : String(err))
    }
  }

  const confirmImportConflict = async (): Promise<void> => {
    if (!importConflict) return
    setImporting(true)
    try {
      await runImport(importConflict.path, importConflict.hint, true)
      setImportConflict(null)
    } catch (err) {
      pushToast('error', '导入配对文件失败', err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const pickAndImport = async (): Promise<void> => {
    const path = await window.studio.pairing.pickFile()
    if (path) await importFile(path)
  }

  const exportRecord = async (record: PairingRecordFile): Promise<void> => {
    try {
      const destination = await window.studio.pairing.exportRecord(record.udid, record.kind)
      if (destination) pushToast('success', '配对文件已导出', destination)
    } catch (err) {
      pushToast('error', '导出失败', err instanceof Error ? err.message : String(err))
    }
  }

  const backupRecord = async (record: PairingRecordFile): Promise<void> => {
    try {
      await window.studio.pairing.backup(record.udid, record.kind)
      await refreshPairing()
      pushToast('success', '已保存到配对库', shortUdid(record.udid))
    } catch (err) {
      pushToast('error', '保存失败', err instanceof Error ? err.message : String(err))
    }
  }

  const confirmRemove = async (): Promise<void> => {
    if (!removeTarget) return
    setRemoving(true)
    try {
      await window.studio.pairing.remove(removeTarget.udid, removeTarget.kind)
      await refreshPairing()
      pushToast('success', '已移出配对库', shortUdid(removeTarget.udid))
      setRemoveTarget(null)
    } catch (err) {
      pushToast('error', '移出失败', err instanceof Error ? err.message : String(err))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <div className="page">
      <PageHeader
        kicker="PAIRING"
        title="配对文件"
        description="保存、导入和导出设备配对记录，用于跨电脑复用和 Wi-Fi 安装。"
        actions={
          <>
            <Button variant="ghost" icon={<FolderOpen size={16} />} onClick={() => void window.studio.pairing.openFolder()}>
              配对库
            </Button>
            <Button variant="primary" icon={<Upload size={16} />} onClick={() => void pickAndImport()}>
              导入配对文件
            </Button>
          </>
        }
      />

      <div className="banner banner-info">
        <KeyRound size={18} />
        <div>
          <div className="banner-title">配对文件相当于设备的访问凭证</div>
          <div className="banner-text">
            用 USB 完成配对后会自动备份到配对库。经典 <code>&lt;设备UDID&gt;.plist</code> 和 iOS 26 的{' '}
            <code>pairingFile.plist</code>（RemotePairing）都支持导入；配对文件包含私钥，请勿分享给他人。
          </div>
        </div>
      </div>

      <div className="pairing-layout">
        <div className="pairing-main">
          {pairing.length === 0 ? (
            <div className="card">
              <DropZone
                accept={['plist']}
                onPaths={(paths) => void importFile(paths[0])}
                onClick={() => void pickAndImport()}
                className="pairing-drop"
              >
                <EmptyState
                  icon={loading.pairing ? <KeyRound size={30} /> : <Upload size={30} />}
                  title={loading.pairing ? '正在读取配对库…' : '还没有配对文件'}
                  description="在「设备」页面用 USB 配对设备，或把 <设备UDID>.plist / iOS 26 pairingFile.plist 拖到这里导入。"
                  actions={
                    <Button variant="primary" icon={<Upload size={16} />} onClick={(event) => { event.stopPropagation(); void pickAndImport() }}>
                      导入配对文件
                    </Button>
                  }
                />
              </DropZone>
            </div>
          ) : (
            <div className="card pairing-table-card">
              <div className="pairing-table-head">
                <span>设备 / 标识</span>
                <span>来源</span>
                <span>更新时间</span>
                <span>大小</span>
                <span />
              </div>
              {pairing.map((record) => (
                <div key={`${record.kind}:${record.udid}`} className="pairing-row">
                  <div className="pairing-udid">
                    <span className="pairing-key-icon">
                      <KeyRound size={15} />
                    </span>
                    <div>
                      <div className="pairing-udid-full" title={record.udid}>
                        {shortUdid(record.udid)}
                        {record.kind === 'remote' ? <span className="pairing-remote-label">iOS 26</span> : null}
                      </div>
                      <div className="pairing-host">
                        {record.kind === 'remote'
                          ? `RemotePairing ${record.remoteId ? record.remoteId.slice(0, 8) : '—'}`
                          : `HostID ${record.hostId ? record.hostId.slice(0, 8) : '—'}`}
                        <CopyButton value={record.kind === 'remote' ? record.remoteId ?? record.udid : record.udid} />
                      </div>
                    </div>
                  </div>
                  <div className="pairing-source">
                    <Badge
                      variant={record.kind === 'remote' ? 'warning' : record.source === 'local' ? 'success' : 'info'}
                      icon={record.kind === 'remote' ? <KeyRound size={13} /> : record.source === 'local' ? <ShieldCheck size={13} /> : <Download size={13} />}
                    >
                      {record.kind === 'remote' ? 'RemotePairing' : record.source === 'local' ? '本机配对' : '已导入'}
                    </Badge>
                    {record.backedUp ? <Badge variant="outline">已备份</Badge> : <Badge variant="warning">未备份</Badge>}
                  </div>
                  <div className="pairing-date">{formatDateTime(record.modifiedAt)}</div>
                  <div className="pairing-size">{formatBytes(record.size)}</div>
                  <div className="pairing-actions">
                    <Button size="sm" variant="ghost" onClick={() => void exportRecord(record)}>
                      导出
                    </Button>
                    {!record.backedUp ? (
                      <Button size="sm" variant="ghost" onClick={() => void backupRecord(record)}>
                        备份
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setRemoveTarget(record)} icon={<Trash2 size={14} />}>
                        移出
                      </Button>
                    )}
                    <button className="icon-btn" title="显示文件" onClick={() => void window.studio.pairing.reveal(record.path)}>
                      <FolderOpen size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <aside className="pairing-side">
          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>无线安装流程</h2>
                <p>iOS 17+ 推荐这样使用</p>
              </div>
              <Wifi size={18} />
            </div>
            <div className="flow-list">
              <div className="flow-step">
                <span className="flow-num">1</span>
                <div>
                  <div className="flow-title">USB 连接并配对</div>
                  <div className="flow-text">在设备上点击“信任此电脑”，配对文件会自动保存。</div>
                </div>
              </div>
              <div className="flow-step">
                <span className="flow-num">2</span>
                <div>
                  <div className="flow-title">开启无线连接</div>
                  <div className="flow-text">在设备卡片点击「开启无线」，然后断开数据线。</div>
                </div>
              </div>
              <div className="flow-step">
                <span className="flow-num">3</span>
                <div>
                  <div className="flow-title">同一 Wi-Fi 安装</div>
                  <div className="flow-text">设备会以 Wi-Fi 形式出现，即可直接安装签名后的 IPA。</div>
                </div>
              </div>
            </div>
          </section>

          <section className="card side-card">
            <div className="side-card-head">
              <div>
                <h2>安全提示</h2>
                <p>配对文件包含主机私钥</p>
              </div>
              <ShieldAlert size={18} />
            </div>
            <p className="side-note">
              只在可信电脑之间迁移配对文件。不要上传到网盘或公开仓库。如果不再使用某台电脑，请在设备上「设置 → 通用 → 传输或还原
              iPhone → 还原 → 还原位置与隐私」中清除信任记录。
            </p>
          </section>

          <DropZone accept={['plist']} onPaths={(paths) => void importFile(paths[0])} onClick={() => void pickAndImport()} className="pairing-mini-drop">
            <div className="pairing-mini-inner">
              <Upload size={18} />
              <div>
                <div className="pairing-mini-title">拖入配对文件</div>
                <div className="pairing-mini-sub">支持 .plist</div>
              </div>
            </div>
          </DropZone>
        </aside>
      </div>

      <ConfirmDialog
        open={Boolean(importConflict)}
        title="配对记录已存在"
        description={
          importConflict
            ? `配对库中已有 ${importConflict.preview.fileName}，且内容不同。覆盖后将替换现有记录。`
            : undefined
        }
        confirmLabel="覆盖并导入"
        danger
        loading={importing}
        onConfirm={() => void confirmImportConflict()}
        onClose={() => setImportConflict(null)}
      />

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="移出配对库？"
        description={
          removeTarget
            ? `只会从应用配对库中移除 ${shortUdid(removeTarget.udid)}，不会删除设备上正在使用的本机配对记录。`
            : undefined
        }
        confirmLabel="移出"
        loading={removing}
        onConfirm={() => void confirmRemove()}
        onClose={() => setRemoveTarget(null)}
      />
    </div>
  )
}
