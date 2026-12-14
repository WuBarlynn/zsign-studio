import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderOpen,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UploadCloud
} from 'lucide-react'
import { useStudio } from '../state/StudioContext'
import { PageHeader } from '../components/Layout'
import { Badge, Button, EmptyState, Field, Spinner, Switch } from '../components/ui'
import { DropZone } from '../components/DropZone'
import { CopyButton } from '../components/CopyButton'
import { Modal, ConfirmDialog, PromptDialog } from '../components/Modal'
import { expiryLabel, expiryTone, formatDate } from '../lib/format'
import { pushDropConsumer } from '../lib/drop-router'
import type { CertAsset } from '@shared/types'

export function CertificatesPage(): React.JSX.Element {
  const {
    certs,
    loading,
    refreshCerts,
    certImportSeed,
    setCertImportSeed,
    pushToast
  } = useStudio()

  const [importOpen, setImportOpen] = useState(false)
  const [importP12, setImportP12] = useState('')
  const [importProfile, setImportProfile] = useState('')
  const [importPassword, setImportPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [importName, setImportName] = useState('')
  const [setAsDefault, setSetAsDefault] = useState(true)
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<CertAsset | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [renameTarget, setRenameTarget] = useState<CertAsset | null>(null)
  const [renaming, setRenaming] = useState(false)

  useEffect(() => {
    if (!certImportSeed) return
    // Seeds may arrive one material at a time; never clear what the dialog already holds.
    if (certImportSeed.p12Path) setImportP12(certImportSeed.p12Path)
    if (certImportSeed.profilePath) setImportProfile(certImportSeed.profilePath)
    setImportError(null)
    setImportOpen(true)
    setCertImportSeed(null)
  }, [certImportSeed, setCertImportSeed])

  // While the import dialog is open it consumes drops first, so a native drop never jumps pages.
  useEffect(() => {
    if (!importOpen) return
    return pushDropConsumer({
      id: 'cert-import-dialog',
      handle: (paths) => {
        const p12 = paths.filter((file) => /\.(p12|pfx)$/i.test(file))
        const profiles = paths.filter((file) => file.toLowerCase().endsWith('.mobileprovision'))
        if (p12.length === 0 && profiles.length === 0) {
          pushToast('warning', '导入面板只接受证书材料', '请拖入 .p12 与 .mobileprovision')
          return true
        }
        if (p12.length > 0) {
          setImportP12(p12[0])
          setImportError(null)
        }
        if (profiles.length > 0) {
          setImportProfile(profiles[0])
          setImportError(null)
        }
        return true
      }
    })
  }, [importOpen, pushToast])

  const resetImport = (): void => {
    setImportP12('')
    setImportProfile('')
    setImportPassword('')
    setShowPassword(false)
    setImportName('')
    setSetAsDefault(true)
    setImportError(null)
  }

  const closeImport = (): void => {
    if (importing) return
    setImportOpen(false)
    resetImport()
  }

  const handleDroppedFiles = (paths: string[]): void => {
    const p12 = paths.find((file) => /\.(p12|pfx)$/i.test(file))
    const profile = paths.find((file) => /\.mobileprovision$/i.test(file))
    if (!p12 && !profile) {
      pushToast('warning', '不支持的文件', '请拖入 .p12 证书和 .mobileprovision 描述文件')
      return
    }
    if (p12) setImportP12(p12)
    if (profile) setImportProfile(profile)
    if (!importOpen) {
      setImportError(null)
      setImportOpen(true)
    }
  }

  const pickP12 = async (): Promise<void> => {
    const path = await window.studio.dialog.pickFile({
      title: '选择 .p12 证书',
      extensions: ['p12', 'pfx']
    })
    if (!path) return
    setImportP12(path)
    setImportError(null)
    if (!importOpen) setImportOpen(true)
  }

  const pickProfile = async (): Promise<void> => {
    const path = await window.studio.dialog.pickFile({
      title: '选择 .mobileprovision 描述文件',
      extensions: ['mobileprovision']
    })
    if (!path) return
    setImportProfile(path)
    setImportError(null)
    if (!importOpen) setImportOpen(true)
  }

  const submitImport = async (): Promise<void> => {
    setImportError(null)
    if (!importP12) {
      setImportError('请选择 .p12 证书文件')
      return
    }
    if (!importProfile) {
      setImportError('请选择 .mobileprovision 描述文件')
      return
    }
    setImporting(true)
    try {
      const asset = await window.studio.certs.import({
        p12Path: importP12,
        profilePath: importProfile,
        password: importPassword,
        displayName: importName.trim() || undefined
      })
      if (setAsDefault) {
        await window.studio.certs.setActive(asset.id)
      }
      await refreshCerts()
      pushToast('success', '证书已导入', asset.displayName)
      if (asset.requiresPassword && !asset.hasStoredPassword) {
        pushToast('warning', '密码未保存', '系统安全存储不可用，签名时需要重新输入证书密码')
      }
      setImportOpen(false)
      resetImport()
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const confirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await window.studio.certs.delete(deleteTarget.id)
      await refreshCerts()
      pushToast('success', '证书已删除', deleteTarget.displayName)
      setDeleteTarget(null)
    } catch (err) {
      pushToast('error', '删除证书失败', err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(false)
    }
  }

  const submitRename = async (name: string): Promise<void> => {
    if (!renameTarget) return
    setRenaming(true)
    try {
      await window.studio.certs.rename(renameTarget.id, name)
      await refreshCerts()
      pushToast('success', '名称已更新')
      setRenameTarget(null)
    } catch (err) {
      pushToast('error', '重命名失败', err instanceof Error ? err.message : String(err))
    } finally {
      setRenaming(false)
    }
  }

  const setActive = async (cert: CertAsset): Promise<void> => {
    try {
      await window.studio.certs.setActive(cert.id)
      await refreshCerts()
      pushToast('success', '已设为默认证书', cert.displayName)
    } catch (err) {
      pushToast('error', '设置失败', err instanceof Error ? err.message : String(err))
    }
  }

  const clearLegacyPassword = async (cert: CertAsset): Promise<void> => {
    try {
      await window.studio.certs.forgetPassword(cert.id)
      await refreshCerts()
      pushToast('success', '旧版密码已清除', '下次签名时需要重新输入证书密码')
    } catch (err) {
      pushToast('error', '清除旧密码失败', err instanceof Error ? err.message : String(err))
    }
  }

  const card = (cert: CertAsset): React.JSX.Element => {
    const profileExpiryTone = expiryTone(cert.profile.expiresAt)
    const certExpiryTone = expiryTone(cert.notAfter)
    return (
      <section key={cert.id} className={cert.isActive ? 'card cert-card cert-card-active' : 'card cert-card'}>
        <div className="cert-card-head">
          <div className="cert-card-title">
            <span className="cert-shield">
              <ShieldCheck size={22} />
            </span>
            <div>
              <div className="cert-name-row">
                <h3>{cert.displayName}</h3>
                {cert.isActive ? <Badge variant="success">默认</Badge> : null}
                {cert.profile.getTaskAllow ? <Badge variant="info">开发</Badge> : null}
                {cert.profile.provisionsAllDevices ? <Badge variant="violet">企业 / 全设备</Badge> : null}
                {cert.passwordStorage === 'legacy' ? (
                  <Badge variant="warning">旧版密码待迁移</Badge>
                ) : null}
              </div>
              <div className="cert-cn" title={cert.commonName}>
                {cert.commonName}
              </div>
            </div>
          </div>
          <div className="cert-card-actions">
            {cert.passwordStorage === 'legacy' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void clearLegacyPassword(cert)}
                title="清除旧版可逆保存的密码，下次签名时重新输入"
              >
                清除旧密码
              </Button>
            ) : null}
            {!cert.isActive ? (
              <Button size="sm" variant="ghost" onClick={() => void setActive(cert)}>
                设为默认
              </Button>
            ) : null}
            <button className="icon-btn" title="重命名" onClick={() => setRenameTarget(cert)}>
              <Pencil size={15} />
            </button>
            <button className="icon-btn" title="在文件夹中显示" onClick={() => void window.studio.certs.reveal(cert.id)}>
              <FolderOpen size={15} />
            </button>
            <button className="icon-btn icon-btn-danger" title="删除" onClick={() => setDeleteTarget(cert)}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        <div className="cert-meta-grid">
          <div className="cert-meta-item">
            <span className="cert-meta-label">Team ID</span>
            <div className="cert-meta-value">
              <code>{cert.teamId ?? '—'}</code>
              {cert.teamId ? <CopyButton value={cert.teamId} /> : null}
            </div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">组织</span>
            <div className="cert-meta-value">{cert.organization ?? '—'}</div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">证书有效期</span>
            <div className="cert-meta-value">
              <Badge variant={certExpiryTone === 'danger' ? 'danger' : certExpiryTone === 'warn' ? 'warning' : 'success'}>
                {expiryLabel(cert.notAfter)}
              </Badge>
            </div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">描述文件</span>
            <div className="cert-meta-value">{cert.profile.name ?? '—'}</div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">描述文件有效期</span>
            <div className="cert-meta-value">
              <Badge variant={profileExpiryTone === 'danger' ? 'danger' : profileExpiryTone === 'warn' ? 'warning' : 'success'}>
                {expiryLabel(cert.profile.expiresAt)}
              </Badge>
            </div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">App ID</span>
            <div className="cert-meta-value mono ellipsis" title={cert.profile.applicationIdentifier ?? ''}>
              {cert.profile.applicationIdentifier ?? '—'}
            </div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">设备数量</span>
            <div className="cert-meta-value">
              {cert.profile.provisionsAllDevices ? '全部设备' : cert.profile.provisionedDevices ?? '—'}
            </div>
          </div>
          <div className="cert-meta-item">
            <span className="cert-meta-label">UUID</span>
            <div className="cert-meta-value mono ellipsis" title={cert.profile.uuid ?? ''}>
              {cert.profile.uuid ?? '—'}
            </div>
          </div>
        </div>

        <div className="cert-card-foot">
          <span>导入于 {formatDate(cert.createdAt)}</span>
          <span>
            {cert.requiresPassword
              ? cert.hasStoredPassword
                ? '密码已写入系统安全存储'
                : cert.passwordStorage === 'legacy'
                  ? '旧版密码待迁移，建议重新输入'
                  : '密码未保存，签名时需输入'
              : '无密码'}
          </span>
        </div>
      </section>
    )
  }

  return (
    <div className="page">
      <PageHeader
        kicker="CERTIFICATES"
        title="证书"
        description="管理 p12 证书与 mobileprovision 描述文件，签名时可直接复用。"
        actions={
          <Button variant="primary" icon={<Plus size={16} />} onClick={() => setImportOpen(true)}>
            导入证书
          </Button>
        }
      />

      <div className="banner banner-info">
        <ShieldCheck size={18} />
        <div>
          <div className="banner-title">证书保存在本机</div>
          <div className="banner-text">
            p12 与描述文件保存在应用数据目录。密码优先写入系统安全存储，不会写入应用数据文件；系统安全存储不可用时，
            签名需要重新输入密码。
          </div>
        </div>
      </div>

      {certs.length === 0 ? (
        <div className="card">
          <DropZone accept={['p12', 'pfx', 'mobileprovision']} onPaths={handleDroppedFiles} className="cert-drop" onClick={() => setImportOpen(true)}>
            <EmptyState
              icon={loading.certs ? <Spinner /> : <UploadCloud size={32} />}
              title={loading.certs ? '正在读取证书库…' : '还没有导入证书'}
              description="把 .p12 与 .mobileprovision 拖到这里，或点击选择文件。"
              actions={
                <Button variant="primary" icon={<Plus size={16} />} onClick={(event) => { event.stopPropagation(); setImportOpen(true) }}>
                  导入证书
                </Button>
              }
            />
          </DropZone>
        </div>
      ) : (
        <div className="cert-list">{certs.map(card)}</div>
      )}

      <Modal
        open={importOpen}
        title="导入签名证书"
        description="选择 .p12 证书与 .mobileprovision 描述文件，密码会使用系统安全存储加密保存。"
        onClose={closeImport}
        width={620}
        dismissible={!importing}
        footer={
          <>
            <Button variant="ghost" onClick={closeImport} disabled={importing}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void submitImport()} loading={importing}>
              导入证书
            </Button>
          </>
        }
      >
        <div className="import-body">
          <DropZone accept={['p12', 'pfx', 'mobileprovision']} onPaths={handleDroppedFiles} className="import-drop">
            <div className="import-drop-inner">
              <UploadCloud size={22} />
              <span>拖入 .p12 与 .mobileprovision，自动填充下面的文件</span>
            </div>
          </DropZone>

          <div className="file-pick-row">
            <div className={importP12 ? 'file-pick file-pick-filled' : 'file-pick'}>
              <div className="file-pick-copy">
                <span className="file-pick-label">证书文件</span>
                <span className="file-pick-value" title={importP12}>
                  {importP12 ? importP12.split(/[\\/]/).pop() : '未选择 .p12'}
                </span>
              </div>
              <Button size="sm" variant="subtle" onClick={() => void pickP12()}>
                选择
              </Button>
            </div>
            <div className={importProfile ? 'file-pick file-pick-filled' : 'file-pick'}>
              <div className="file-pick-copy">
                <span className="file-pick-label">描述文件</span>
                <span className="file-pick-value" title={importProfile}>
                  {importProfile ? importProfile.split(/[\\/]/).pop() : '未选择 .mobileprovision'}
                </span>
              </div>
              <Button size="sm" variant="subtle" onClick={() => void pickProfile()}>
                选择
              </Button>
            </div>
          </div>

          <Field label="证书密码" hint="如果 .p12 没有密码可留空">
            <div className="input-row">
              <input
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={importPassword}
                placeholder="输入 p12 密码"
                onChange={(event) => setImportPassword(event.target.value)}
                autoComplete="off"
              />
              <Button variant="subtle" onClick={() => setShowPassword((value) => !value)} icon={showPassword ? <EyeOff size={15} /> : <Eye size={15} />}>
                {showPassword ? '隐藏' : '显示'}
              </Button>
            </div>
          </Field>

          <Field label="显示名称" hint="可选，用于区分多个签名身份">
            <input
              className="input"
              value={importName}
              placeholder="例如：公司开发证书"
              onChange={(event) => setImportName(event.target.value)}
            />
          </Field>

          <Switch
            label="设为默认签名证书"
            description="在签名页自动选中该证书"
            checked={setAsDefault}
            onChange={setSetAsDefault}
          />

          {importError ? (
            <div className="inline-warning">
              <AlertTriangle size={14} />
              {importError}
            </div>
          ) : (
            <div className="install-note">
              <CheckCircle2 size={15} />
              证书仅用于本机签名，导入后不会修改原始 p12 / mobileprovision 文件。
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除证书？"
        description={
          deleteTarget
            ? `将删除「${deleteTarget.displayName}」以及保存在本机的 p12 与描述文件。该操作不会影响 Apple 开发者账号中的证书。`
            : undefined
        }
        confirmLabel="删除"
        danger
        loading={deleting}
        onConfirm={() => void confirmDelete()}
        onClose={() => setDeleteTarget(null)}
      />

      <PromptDialog
        open={Boolean(renameTarget)}
        title="重命名证书"
        label="显示名称"
        initialValue={renameTarget?.displayName}
        placeholder="例如：公司开发证书"
        loading={renaming}
        onConfirm={(value) => void submitRename(value)}
        onClose={() => setRenameTarget(null)}
      />
    </div>
  )
}
