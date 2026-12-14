export interface EffectiveVersion {
  version: string
  build: string
}

/**
 * zsign's `-r` writes both CFBundleShortVersionString and CFBundleVersion.
 * Keep the UI and the submitted request based on the same calculation.
 */
export function resolveVersionAndBuild(
  override: string,
  originalVersion: string,
  originalBuild: string
): EffectiveVersion {
  const value = override.trim()
  if (!value) {
    return { version: originalVersion, build: originalBuild }
  }
  return { version: value, build: value }
}
