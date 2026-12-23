// Strips files the Sites uploader refuses (hidden files and source maps)
// and guarantees ./dist/worker/index.js exists for deploy.json.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const distDir = new URL('../dist', import.meta.url).pathname
const candidates = [join(distDir, 'apex_gp'), join(distDir, 'apex-gp')]
const targetWorkerDir = join(distDir, 'worker')

for (const candidate of candidates) {
  if (existsSync(join(candidate, 'index.js'))) {
    mkdirSync(targetWorkerDir, { recursive: true })
    cpSync(candidate, targetWorkerDir, { recursive: true, force: true })
    break
  }
}

function clean(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith('.') || name.endsWith('.map')) {
      rmSync(path, { recursive: true, force: true })
      continue
    }
    if (statSync(path).isDirectory()) clean(path)
  }
}

clean(distDir)
