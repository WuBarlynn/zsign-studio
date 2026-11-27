import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type {
  JobEvent,
  JobKind,
  JobResult,
  JobStage,
  JobState,
  JobStatus
} from '../../shared/types'
import { error as logError } from './log'

const MAX_LOG_LINES = 4000

export class Job {
  readonly id: string
  readonly kind: JobKind
  readonly startedAt: number
  readonly controller = new AbortController()
  private state: JobState
  private lines: string[] = []

  constructor(kind: JobKind) {
    this.id = randomUUID()
    this.kind = kind
    this.startedAt = Date.now()
    this.state = {
      jobId: this.id,
      kind,
      status: 'running',
      stage: 'preparing',
      startedAt: this.startedAt
    }
  }

  get snapshot(): JobState {
    return { ...this.state }
  }

  get signal(): AbortSignal {
    return this.controller.signal
  }

  get logText(): string {
    return this.lines.join('\n')
  }

  log(line: string, stream: 'stdout' | 'stderr' | 'system' = 'system'): void {
    const clean = line.replace(/\r/g, '')
    if (!clean) return
    const prefix = stream === 'stderr' ? '[stderr] ' : ''
    this.lines.push(prefix + clean)
    if (this.lines.length > MAX_LOG_LINES) {
      this.lines = this.lines.slice(-MAX_LOG_LINES)
    }
    emit({
      type: 'log',
      jobId: this.id,
      line: { jobId: this.id, line: clean, stream }
    })
  }

  stage(stage: JobStage): void {
    if (this.state.stage === stage || this.state.status !== 'running') return
    this.state.stage = stage
    emit({ type: 'state', jobId: this.id, state: this.snapshot })
  }

  setTransport(transport: string): void {
    this.state.transport = transport
    emit({ type: 'state', jobId: this.id, state: this.snapshot })
  }

  finish(status: Exclude<JobStatus, 'running'>, payload: { error?: string; result?: JobResult } = {}): void {
    if (this.state.status !== 'running') return
    this.state.status = status
    this.state.finishedAt = Date.now()
    if (payload.error) this.state.error = payload.error
    if (payload.result) this.state.result = payload.result
    emit({ type: 'state', jobId: this.id, state: this.snapshot })
  }

  cancel(): void {
    if (this.state.status !== 'running') return
    this.controller.abort()
  }
}

function emit(event: JobEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('studio:job-event', event)
    }
  }
}

const jobs = new Map<string, Job>()
let activeJob: Job | null = null

export function startJob(kind: JobKind): Job {
  if (activeJob && activeJob.snapshot.status === 'running') {
    throw new Error('已有任务正在进行，请等待完成或先取消。')
  }
  const job = new Job(kind)
  jobs.set(job.id, job)
  activeJob = job
  emit({ type: 'state', jobId: job.id, state: job.snapshot })
  return job
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id)
}

export function getActiveJob(): Job | null {
  return activeJob && activeJob.snapshot.status === 'running' ? activeJob : null
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id)
  if (!job) return false
  job.cancel()
  return true
}

export function releaseJob(job: Job): void {
  if (activeJob?.id === job.id) {
    activeJob = null
  }
  if (jobs.size > 30) {
    const completed = [...jobs.values()]
      .filter((item) => item.snapshot.status !== 'running')
      .slice(0, jobs.size - 20)
    for (const item of completed) jobs.delete(item.id)
  }
}

export function reportJobCrash(job: Job, err: unknown): void {
  logError('job failed', err)
  job.finish('failed', { error: err instanceof Error ? err.message : String(err) })
  releaseJob(job)
}
