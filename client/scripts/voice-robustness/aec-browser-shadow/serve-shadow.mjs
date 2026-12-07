import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { atomicWrite, digest } from '../checkpoint.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const client = resolve(scripts, '../../..')
const repo = resolve(client, '..')
const output = resolve(repo, 'output/aec-browser-shadow-v1-20261130-resume')
const args = process.argv.slice(2)
function argument(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const captures = resolve(repo, argument('--captures', join(output, 'full')))
const selected = argument('--scenes', '')
const soakOverride = argument('--soak-seconds', '')
await mkdir(captures, { recursive: true })

const frozenBytes = await readFile(join(output, 'frozen-inputs.json'))
const frozen = JSON.parse(frozenBytes)
await validateFrozen(frozen)
const manifestBytes = await readFile(join(output, 'fixture-manifest.json'))
const manifest = JSON.parse(manifestBytes)
if (digest(manifestBytes) !== frozen.fixtureManifestSha256) throw new Error('Fixture manifest hash mismatch')
let scenes = manifest.scenes.map(scene => structuredClone(scene))
if (selected) {
  const names = new Set(selected.split(',').map(name => name.trim()).filter(Boolean))
  scenes = scenes.filter(scene => names.has(scene.id))
  if (!scenes.length) throw new Error('No requested scenes')
}
if (soakOverride) {
  const seconds = Number(soakOverride)
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600) throw new Error('Invalid soak duration')
  const soak = scenes.find(scene => scene.id === 'soak-10m')
  if (soak) {
    soak.durationSeconds = seconds
    soak.snapshotOffsetsSeconds = Array.from({ length: Math.max(1, Math.floor((seconds - 20) / 60)) }, (_, index) => 10 + index * 60).filter(value => value < seconds - 5)
  }
}
const sceneIds = new Set(scenes.map(scene => scene.id))
const config = {
  id: frozen.id,
  model: frozen.model,
  candidate: frozen.candidate,
  smartNet: { model: 'smartnet-v54-clicks-v1', quietProtection: 'protect12-bounded-v1', pauseSuppression: true },
  bridgeDelaySamples: 480,
  frozenGatesSha256: frozen.gatesSha256,
  frozenInputsSha256: digest(frozenBytes),
  scenes,
  plannedDurationSeconds: scenes.reduce((total, scene) => total + scene.durationSeconds, 0),
}
const page = await readFile(join(scripts, 'shadow-page.html'), 'utf8')
const provenance = {
  serverSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  frozenInputsSha256: digest(frozenBytes),
  gatesSha256: frozen.gatesSha256,
  fixtureManifestSha256: frozen.fixtureManifestSha256,
  scenes: scenes.map(scene => scene.id),
  servedModules: [],
}

const plugin = {
  name: 'isolated-aec-browser-shadow-v1',
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (request.method === 'GET' && url.pathname === '/__aec-shadow/') {
          response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end(page)
          return
        }
        if (request.method === 'GET' && url.pathname === '/__aec-shadow/config.json') {
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end(JSON.stringify(config))
          return
        }
        if (request.method === 'GET' && url.pathname.startsWith('/__aec-shadow/fixture/')) {
          const parts = url.pathname.split('/')
          const id = parts[3]
          const file = parts[4]
          const scene = scenes.find(value => value.id === id)
          if (!scene || (file !== scene.referenceFile && file !== scene.nearFile)) throw new Error('Unknown fixture')
          const bytes = await readFile(join(output, 'fixtures', file))
          response.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' })
          response.end(bytes)
          return
        }
        if (request.method === 'POST' && url.pathname.startsWith('/__aec-shadow/')) {
          const parts = url.pathname.split('/')
          const kind = parts[2]
          const id = parts[3]
          if (!sceneIds.has(id)) throw new Error('Unknown scene')
          const chunks = []
          let size = 0
          for await (const chunk of request) {
            size += chunk.length
            if (size > 96 * 1024 * 1024) throw new Error('Upload too large')
            chunks.push(chunk)
          }
          const bytes = Buffer.concat(chunks)
          if (kind === 'capture') {
            if (bytes.length < 12) throw new Error('Short capture header')
            const count = bytes.readUInt32LE(0)
            const rate = bytes.readUInt32LE(4)
            const channels = bytes.readUInt32LE(8)
            if (rate !== 48000 || channels !== 9 || count > 700 * 48000 || bytes.length !== 12 + count * channels * 4) throw new Error('Invalid capture shape')
            await atomicWrite(join(captures, `${id}.capture.f32`), bytes)
          } else if (kind === 'snapshots') {
            if (bytes.length < 28 || bytes.toString('ascii', 0, 4) !== 'AEC1') throw new Error(`Invalid snapshot header: length=${bytes.length} magic=${JSON.stringify(bytes.toString('ascii', 0, 4))}`)
            const snapshotCount = bytes.readUInt32LE(4)
            const rate = bytes.readUInt32LE(8)
            const channels = bytes.readUInt32LE(12)
            const samples = bytes.readUInt32LE(16)
            if (rate !== 48000 || channels !== 9 || samples !== 48000 || snapshotCount > 20 || bytes.length !== 24 + snapshotCount * 4 + snapshotCount * channels * samples * 4) throw new Error('Invalid snapshot shape')
            await atomicWrite(join(captures, `${id}.snapshots.f32`), bytes)
          } else if (kind === 'metadata') {
            const metadata = JSON.parse(bytes)
            await atomicWrite(join(captures, `${id}.metadata.json`), JSON.stringify({ ...metadata, provenanceSha256: digest(frozenBytes) }, null, 2))
          } else if (kind === 'cleanup') {
            await atomicWrite(join(captures, `${id}.cleanup.json`), JSON.stringify(JSON.parse(bytes), null, 2))
          } else throw new Error('Unknown upload')
          response.writeHead(200)
          response.end('saved')
          return
        }
        next()
      } catch (error) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(error instanceof Error ? error.message : String(error))
      }
    })
  },
}

const server = await createServer({
  root: client,
  configFile: resolve(client, 'vite.config.ts'),
  cacheDir: join(captures, '.vite-cache'),
  plugins: [plugin],
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
})
await server.listen()
const port = server.httpServer.address().port
for (const url of [
  '/scripts/voice-robustness/aec-browser-shadow/shadow-browser.mjs',
  '/scripts/voice-robustness/aec-browser-shadow/shadow-aec-worklet.ts',
  '/scripts/voice-robustness/aec-browser-shadow/shadow-capture-worklet.mjs',
  '/src/lib/audio/smartnet.ts',
  '/src/lib/audio/smartnetWorker.ts',
  '/src/lib/audio/smartnetWorklet.ts',
]) {
  const transformed = await server.transformRequest(url)
  if (!transformed?.code) throw new Error(`Vite did not transform ${url}`)
  provenance.servedModules.push({ url, servedSha256: digest(Buffer.from(transformed.code)) })
}
await atomicWrite(join(captures, 'served-source.json'), JSON.stringify(provenance, null, 2))
await atomicWrite(join(captures, 'server.json'), JSON.stringify({ pid: process.pid, port, url: `http://127.0.0.1:${port}/__aec-shadow/`, plannedDurationSeconds: config.plannedDurationSeconds }, null, 2))
console.log(`AEC browser shadow: http://127.0.0.1:${port}/__aec-shadow/`)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await server.close(); process.exit(0) })

async function validateFrozen(value) {
  for (const [path, expected] of Object.entries(value.sources)) {
    if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
  }
  for (const [path, expected] of Object.entries(value.inputs)) {
    if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
  }
  if (digest(await readFile(resolve(repo, value.model.path))) !== value.model.sha256) throw new Error('Frozen model changed')
}
