import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const version = process.argv[2]
if (!version || !/^\d+\.\d+\.\d+/.test(version)) {
  console.error('usage: node scripts/sync-version.mjs <version>')
  process.exit(1)
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function updateJson(relative) {
  const file = path.join(root, relative)
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  data.version = version
  if (data.packages && data.packages['']) data.packages[''].version = version
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
  console.log(`[version] ${relative} -> ${version}`)
}

function updateCargoToml() {
  const file = path.join(root, 'src-tauri', 'Cargo.toml')
  const text = fs.readFileSync(file, 'utf8')
  const next = text.replace(/^version = "[^"]*"/m, `version = "${version}"`)
  if (next === text && !text.includes(`version = "${version}"`)) {
    throw new Error('failed to update src-tauri/Cargo.toml version')
  }
  fs.writeFileSync(file, next)
  console.log(`[version] src-tauri/Cargo.toml -> ${version}`)
}

function updateCargoLock() {
  const file = path.join(root, 'src-tauri', 'Cargo.lock')
  const text = fs.readFileSync(file, 'utf8')
  const next = text.replace(
    /(\[\[package\]\]\nname = "zsign-studio"\nversion = ")[^"]*(")/,
    `$1${version}$2`
  )
  if (next === text && !text.includes(`name = "zsign-studio"\nversion = "${version}"`)) {
    throw new Error('failed to update src-tauri/Cargo.lock version')
  }
  fs.writeFileSync(file, next)
  console.log(`[version] src-tauri/Cargo.lock -> ${version}`)
}

updateJson('package.json')
updateJson('package-lock.json')
updateJson('src-tauri/tauri.conf.json')
updateCargoToml()
updateCargoLock()
