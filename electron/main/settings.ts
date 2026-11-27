import fs from 'node:fs'
import type { StudioSettings } from '../../shared/types'
import { defaultOutputDir, settingsFile } from './paths'
import { error, log } from './log'

function defaults(): StudioSettings {
  return {
    theme: 'light',
    outputDir: defaultOutputDir(),
    autoInstallAfterSign: false,
    openOutputAfterSign: false
  }
}

let cached: StudioSettings | null = null

export function getSettings(): StudioSettings {
  if (cached) return cached
  const base = defaults()
  try {
    const raw = fs.readFileSync(settingsFile(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<StudioSettings>
    cached = { ...base, ...parsed }
  } catch {
    cached = base
  }
  return cached
}

export function updateSettings(patch: Partial<StudioSettings>): StudioSettings {
  const current = getSettings()
  const next: StudioSettings = { ...current, ...patch }
  if (next.theme !== 'dark' && next.theme !== 'light' && next.theme !== 'system') {
    next.theme = 'light'
  }
  cached = next
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  } catch (err) {
    error('failed to persist settings', err)
  }
  log('settings updated', patch)
  return next
}
