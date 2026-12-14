import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Cross-layer contract: every invoke and listen in the renderer must exist on the Rust side.
const root = fileURLToPath(new URL('../../../../', import.meta.url))
const apiSource = readFileSync(`${root}src/renderer/src/tauri-api.ts`, 'utf8')
const rustSources = ['main.rs', 'jobs.rs']
  .map((file) => readFileSync(`${root}src-tauri/src/${file}`, 'utf8'))
  .join('\n')

function invokedCommands(source: string): string[] {
  const matches = source.matchAll(/invoke(?:<[^>]*>)?\(\s*'([a-z0-9_]+)'/g)
  return [...new Set(Array.from(matches, (match) => match[1]))]
}

function registeredCommands(source: string): string[] {
  const block = source.match(/generate_handler!\[([\s\S]*?)\]/)
  if (!block) throw new Error('generate_handler![] not found in main.rs')
  return [
    ...new Set(
      block[1]
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ]
}

function listenedEvents(source: string): string[] {
  const matches = source.matchAll(/subscribe<[^>]*>\('([a-z:-]+)'/g)
  return [...new Set(Array.from(matches, (match) => match[1]))]
}

function emittedEvents(source: string): string[] {
  const matches = source.matchAll(/emit\(\s*"([a-z:-]+)"/g)
  return [...new Set(Array.from(matches, (match) => match[1]))]
}

describe('renderer to Rust contract', () => {
  it('registers every command the renderer invokes', () => {
    const invoked = invokedCommands(apiSource)
    const registered = new Set(registeredCommands(rustSources))
    expect(invoked.filter((command) => !registered.has(command))).toEqual([])
    expect(invoked.length).toBeGreaterThan(0)
  })

  it('invokes every registered command from the renderer', () => {
    const invoked = new Set(invokedCommands(apiSource))
    const registered = registeredCommands(rustSources)
    expect(registered.filter((command) => !invoked.has(command))).toEqual([])
  })

  it('emits every event the renderer listens to', () => {
    const listened = listenedEvents(apiSource)
    const emitted = new Set(emittedEvents(rustSources))
    expect(listened.length).toBeGreaterThan(0)
    expect(listened.filter((event) => !emitted.has(event))).toEqual([])
  })
})
