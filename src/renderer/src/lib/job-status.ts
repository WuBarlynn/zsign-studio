import type { JobStatus } from '@shared/types'

/** A task still owns the pipeline while it is running or waiting for its process to exit. */
export function isJobBusy(status: JobStatus | null | undefined): boolean {
  return status === 'running' || status === 'canceling'
}
