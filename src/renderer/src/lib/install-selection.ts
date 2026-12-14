import type { IpaInfo } from '@shared/types'

/**
 * The install dialog must not keep a path that is independent from the
 * successfully parsed IPA. Only a `ready` selection is submittable.
 */
export type InstallSelection =
  | { status: 'empty' }
  | { status: 'loading'; requestId: number; path: string }
  | { status: 'ready'; requestId: number; info: IpaInfo }
  | { status: 'failed'; requestId: number; path: string; error: string }

export function installSelectionPath(selection: InstallSelection): string | null {
  return selection.status === 'ready' ? selection.info.path : null
}

export function isCurrentInstallRequest(
  selection: InstallSelection,
  requestId: number
): boolean {
  return selection.status !== 'empty' && selection.requestId === requestId
}

export function canBeginInstall(
  selection: InstallSelection,
  targetOnline: boolean,
  submitting: boolean
): boolean {
  return selection.status === 'ready' && targetOnline && !submitting
}
