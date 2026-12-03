import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const platform =
  process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux'
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const key = `${platform}-${arch}`
const source = path.join(projectRoot, 'resources', 'bin', key)
const targetRoot = path.join(projectRoot, 'src-tauri', 'resources', 'bin')
const target = path.join(targetRoot, key)

if (!fs.existsSync(source)) {
  console.error(`[tauri] missing backend resources: ${source}`)
  console.error('[tauri] build zsign and pymobiledevice3 first')
  process.exit(1)
}

fs.rmSync(targetRoot, { recursive: true, force: true })
fs.mkdirSync(targetRoot, { recursive: true })
fs.cpSync(source, target, { recursive: true, force: true })
console.log(`[tauri] prepared resources for ${key}`)
