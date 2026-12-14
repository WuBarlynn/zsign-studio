export type ArtifactRetryDecision = 'blocked-no-device' | 'confirm-target' | 'ready'

/**
 * A retained artifact remembers its original target. Installing it on another
 * device must be an explicit choice, and no device means nothing to install to.
 */
export function retryArtifactDecision(
  artifactUdid: string | undefined,
  selectedUdid: string | undefined
): ArtifactRetryDecision {
  if (!selectedUdid) return 'blocked-no-device'
  if (!artifactUdid) return 'ready'
  return artifactUdid.toLowerCase() === selectedUdid.toLowerCase()
    ? 'ready'
    : 'confirm-target'
}
