import { access, readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

export async function resolvePlaywright() {
  const explicit = process.env.PLAYWRIGHT_MODULE
  if (explicit) {
    const packageDir = resolve(explicit)
    const metadata = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
    const modulePath = join(packageDir, metadata.exports?.['.']?.import ?? 'index.mjs')
    return { chromium: (await import(pathToFileURL(modulePath).href)).chromium, packageDir, version: metadata.version }
  }

  const local = resolve('node_modules/playwright/package.json')
  if (await exists(local)) {
    const packageDir = resolve('node_modules/playwright')
    const metadata = JSON.parse(await readFile(local, 'utf8'))
    const modulePath = join(packageDir, metadata.exports?.['.']?.import ?? 'index.mjs')
    return { chromium: (await import(pathToFileURL(modulePath).href)).chromium, packageDir, version: metadata.version }
  }

  const cache = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'npm-cache', '_npx')
  const candidates = []
  for (const entry of await readdir(cache, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const packageDir = join(cache, entry.name, 'node_modules', 'playwright')
    const packagePath = join(packageDir, 'package.json')
    if (!await exists(packagePath)) continue
    const metadata = JSON.parse(await readFile(packagePath, 'utf8'))
    candidates.push({ packageDir, version: metadata.version, metadata })
  }
  candidates.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
  if (!candidates.length) throw new Error('Playwright not found. Set PLAYWRIGHT_MODULE to an installed playwright package directory.')
  const selected = candidates[0]
  const modulePath = join(selected.packageDir, selected.metadata.exports?.['.']?.import ?? 'index.mjs')
  return { chromium: (await import(pathToFileURL(modulePath).href)).chromium, packageDir: selected.packageDir, version: selected.version }
}
