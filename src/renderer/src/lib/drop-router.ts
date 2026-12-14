export type DropFileKind = 'ipa' | 'cert' | 'profile' | 'pairing' | 'unknown'

export interface DropGroups {
  ipa: string[]
  cert: string[]
  profile: string[]
  pairing: string[]
  unknown: string[]
}

export function classifyDroppedPaths(paths: string[]): DropGroups {
  const groups: DropGroups = { ipa: [], cert: [], profile: [], pairing: [], unknown: [] }
  for (const path of paths) {
    const lower = path.toLowerCase()
    if (lower.endsWith('.ipa')) groups.ipa.push(path)
    else if (lower.endsWith('.p12') || lower.endsWith('.pfx')) groups.cert.push(path)
    else if (lower.endsWith('.mobileprovision')) groups.profile.push(path)
    else if (lower.endsWith('.plist')) groups.pairing.push(path)
    else groups.unknown.push(path)
  }
  return groups
}

export interface DropConsumer {
  id: string
  /** Return true when this consumer handled the drop and routing must stop. */
  handle: (paths: string[]) => boolean
}

const consumers: DropConsumer[] = []

/** Overlays register while mounted; the last registered consumer has priority. */
export function pushDropConsumer(consumer: DropConsumer): () => void {
  consumers.push(consumer)
  return () => {
    const index = consumers.lastIndexOf(consumer)
    if (index >= 0) consumers.splice(index, 1)
  }
}

export function deliverDroppedPaths(paths: string[]): boolean {
  for (let index = consumers.length - 1; index >= 0; index -= 1) {
    try {
      if (consumers[index].handle(paths)) return true
    } catch {
      // A broken overlay must not block the pages underneath.
    }
  }
  return false
}

export function resetDropConsumers(): void {
  consumers.length = 0
}
