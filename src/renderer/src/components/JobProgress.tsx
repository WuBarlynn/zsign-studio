import React, { useEffect, useMemo, useState } from 'react'
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
  XCircle
} from 'lucide-react'
import type { JobLogLine, JobState } from '@shared/types'
import { Button, Spinner } from './ui'
import { LogConsole } from './LogConsole'
import { formatDuration } from '../lib/format'
import { isJobBusy } from '../lib/job-status'

type StepState = 'done' | 'active' | 'pending' | 'error' | 'canceled' | 'skipped'

const STEP_LABELS: Record<JobState['kind'], string[]> = {
  sign: ['准备 IPA', '重签名', '重新打包'],
  install: ['准备 IPA', '安装'],
  pair: ['等待设备信任', '保存配对文件'],
  wifi: ['开启无线连接']
}

function stageIndex(job: JobState, withInstall: boolean): number {
  switch (job.kind) {
    case 'sign': {
      if (job.stage === 'preparing') return 0
      if (job.stage === 'signing') return 1
      if (job.stage === 'packaging') return 2
      if (job.stage === 'installing') return 3
      return withInstall ? 3 : 2
    }
    case 'install':
      return job.stage === 'preparing' ? 0 : 1
    case 'pair':
      return 0
    case 'wifi':
      return 0
  }
}

function runningTitle(job: JobState): string {
  if (job.kind === 'sign') {
    if (job.stage === 'preparing') return '正在准备 IPA…'
    if (job.stage === 'signing') return '正在重签名…'
    if (job.stage === 'packaging') return '正在重新打包…'
    if (job.stage === 'installing') return '正在安装到设备…'
    return '正在处理…'
  }
  if (job.kind === 'install') return '正在安装到设备…'
  if (job.kind === 'pair') return '等待设备确认信任…'
  return '正在开启无线连接…'
}

function successTitle(job: JobState): string {
  if (job.kind === 'sign') {
    if (job.result?.installed) {
      return job.result.installed.ok ? '签名并安装完成' : '签名完成，安装未成功'
    }
    return '签名完成'
  }
  if (job.kind === 'install') return '安装完成'
  if (job.kind === 'pair') return '配对完成'
  return '无线连接已开启'
}

export function JobProgress({
  job,
  logs,
  onCancel,
  onDismiss,
  installRequested = false,
  children
}: {
  job: JobState | null
  logs: JobLogLine[]
  onCancel: () => void
  onDismiss?: () => void
  installRequested?: boolean
  children?: React.ReactNode
}): React.JSX.Element | null {
  const [now, setNow] = useState(() => Date.now())
  const [showLogs, setShowLogs] = useState(false)
  const [logsTouched, setLogsTouched] = useState(false)

  useEffect(() => {
    if (!job || !isJobBusy(job.status)) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job?.jobId, job?.status])

  useEffect(() => {
    if (!job) return
    if (isJobBusy(job.status) && !logsTouched) {
      setShowLogs(true)
    }
    if (job.status === 'failed') {
      setShowLogs(true)
    }
  }, [job?.status, job?.jobId, logsTouched])

  const labels = useMemo(() => {
    const base = STEP_LABELS[job?.kind ?? 'sign']
    if (job?.kind === 'sign' && installRequested) {
      return [...base, '安装到设备']
    }
    return base
  }, [job?.kind, installRequested])

  if (!job) return null

  const current = stageIndex(job, installRequested)
  const finishedAt = job.finishedAt ?? now
  const elapsed = finishedAt - job.startedAt

  const stateFor = (index: number): StepState => {
    if (job.status === 'success') {
      if (job.kind === 'sign' && installRequested && index === 3) {
        if (job.result?.installed && !job.result.installed.ok) return 'error'
        if (!job.result?.installed) return 'skipped'
      }
      return 'done'
    }
    if (job.status === 'failed') {
      if (index < current) return 'done'
      if (index === current) return 'error'
      return 'pending'
    }
    if (job.status === 'canceled') {
      if (index < current) return 'done'
      if (index === current) return 'canceled'
      return 'pending'
    }
    if (index < current) return 'done'
    if (index === current) return 'active'
    return 'pending'
  }

  const statusIcon = isJobBusy(job.status) ? (
    <Loader2 size={20} className="spin" />
  ) : job.status === 'success' ? (
    <CheckCircle2 size={20} />
  ) : job.status === 'failed' ? (
    <XCircle size={20} />
  ) : (
    <Ban size={20} />
  )

  return (
    <div className={`job-card job-${job.status}`}>
      <div className="job-head">
        <div className="job-title">
          <span className="job-status-icon">{statusIcon}</span>
          <div>
            <div className="job-title-text">
              {job.status === 'canceling'
                ? '正在取消…'
                : job.status === 'running'
                  ? runningTitle(job)
                  : job.status === 'success'
                    ? successTitle(job)
                    : job.status === 'failed'
                      ? '任务失败'
                      : '任务已取消'}
            </div>
            <div className="job-meta">
              {isJobBusy(job.status) ? `已用时 ${formatDuration(elapsed)}` : `耗时 ${formatDuration(elapsed)}`}
              {job.transport ? ` · ${job.transport}` : ''}
            </div>
          </div>
        </div>
        <div className="job-actions">
          <button className="log-toggle" onClick={() => { setLogsTouched(true); setShowLogs((value) => !value) }}>
            运行日志
            {showLogs ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {job.status === 'running' ? (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              取消
            </Button>
          ) : job.status === 'canceling' ? (
            <Button size="sm" variant="ghost" disabled>
              正在取消
            </Button>
          ) : onDismiss ? (
            <button className="icon-btn icon-btn-sm" onClick={onDismiss} aria-label="关闭">
              <X size={14} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="stepper">
        {labels.map((label, index) => {
          const state = stateFor(index)
          return (
            <div key={label} className={`step step-${state}`}>
              <span className="step-dot">
                {state === 'done' ? (
                  <Check size={13} />
                ) : state === 'active' ? (
                  <Spinner small />
                ) : state === 'error' ? (
                  <X size={13} />
                ) : state === 'canceled' ? (
                  <Ban size={12} />
                ) : state === 'skipped' ? (
                  <span className="step-skip">–</span>
                ) : (
                  <span className="step-num">{index + 1}</span>
                )}
              </span>
              <span className="step-label">{label}</span>
              {index < labels.length - 1 ? <span className="step-line" /> : null}
            </div>
          )
        })}
      </div>

      {job.error ? <div className="job-error">{job.error}</div> : null}
      {job.result?.installed &&
      !job.result.installed.ok &&
      job.result.installed.error &&
      job.result.installed.error !== job.error ? (
        <div className="job-warning">安装失败：{job.result.installed.error}</div>
      ) : null}
      {job.result?.installed?.attempts?.length ? (
        <div className="attempt-list">
          {job.result.installed.attempts.map((attempt, index) => (
            <div
              key={`${attempt.label}-${index}`}
              className={`attempt-row ${attempt.ok ? 'attempt-ok' : 'attempt-fail'}`}
            >
              {attempt.ok ? <Check size={12} /> : <X size={12} />}
              <span className="attempt-label">{attempt.label}</span>
              <span className="attempt-note" title={attempt.summary}>
                {attempt.summary ?? (attempt.ok ? '成功' : '失败')}
              </span>
              <span className="attempt-time">{formatDuration(attempt.elapsedMs)}</span>
            </div>
          ))}
        </div>
      ) : null}

      {children ? <div className="job-extra">{children}</div> : null}

      {showLogs ? <LogConsole lines={logs} maxHeight={230} /> : null}
    </div>
  )
}
