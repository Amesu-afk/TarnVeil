import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const assetsRoot = join(clientRoot, 'smartnet-assets')
const contractPath = join(assetsRoot, 'smartnet-v54-clicks-v1.json')
const contract = JSON.parse(await readFile(contractPath, 'utf8'))
const modelPath = join(assetsRoot, contract.file)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const force = process.argv.includes('--force')

async function verified(bytes) {
  if (bytes.byteLength !== contract.bytes) {
    throw new Error(`SmartNet size mismatch: expected ${contract.bytes}, got ${bytes.byteLength}`)
  }
  const sha256 = digest(bytes)
  if (sha256 !== contract.sha256) {
    throw new Error(`SmartNet SHA-256 mismatch: expected ${contract.sha256}, got ${sha256}`)
  }
  return sha256
}

let ready = false
if (!force) {
  try {
    const existing = await readFile(modelPath)
    const sha256 = await verified(existing)
    console.log(`SmartNet contract asset already present: ${contract.file} (${sha256})`)
    ready = true
  } catch (error) {
    console.warn(`SmartNet contract asset needs repair: ${error?.message ?? error}`)
  }
}

if (!ready) {
  console.log(`Downloading pinned SmartNet contract asset: ${contract.sourceUrl}`)
  const response = await fetch(contract.sourceUrl)
  if (!response.ok) throw new Error(`SmartNet download failed: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const sha256 = await verified(bytes)
  await mkdir(assetsRoot, { recursive: true })
  const temporary = `${modelPath}.tmp`
  await writeFile(temporary, bytes)
  await rename(temporary, modelPath)
  console.log(`SmartNet contract asset ready: ${contract.file} (${sha256})`)
}
