import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { atomicWrite, digest } from '../checkpoint.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const client = resolve(scripts, '../../..')
const repo = resolve(client, '..')
const output = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const args = process.argv.slice(2)
function argument(name, fallback) { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const captures = resolve(repo, argument('--captures', join(output, 'full')))
await mkdir(captures, { recursive: true })
const frozenBytes = await readFile(join(output, 'frozen-inputs.json'))
const frozen = JSON.parse(frozenBytes)
await validateFrozen(frozen)
const manifestBytes = await readFile(join(output, 'fixture-manifest.json'))
const manifest = JSON.parse(manifestBytes)
if (digest(manifestBytes) !== frozen.fixtureManifestSha256) throw new Error('Fixture manifest hash mismatch')
const config = {
  id: frozen.id,
  model: frozen.model,
  candidate: frozen.candidate,
  smartNetPolicy: { path: 'client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts', sha256: frozen.sources['client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts'] },
  smartNet: { model: 'smartnet-v54-clicks-v1', quietProtection: 'protect12-bounded-v1', pauseSuppression: true },
  bridgeDelaySamples: 480,
  frozenGatesSha256: frozen.gatesSha256,
  frozenInputsSha256: digest(frozenBytes),
  scenes: manifest.scenes,
  lifecycle: manifest.lifecycle,
  plannedDurationSeconds: manifest.scenes.reduce((total, scene) => total + scene.durationSeconds, 0),
  lifecyclePlannedDurationSeconds: manifest.lifecycle.plannedDurationSeconds,
}
const page = await readFile(join(scripts, 'shadow-page.html'), 'utf8')
const provenance = { serverSha256: digest(await readFile(fileURLToPath(import.meta.url))), frozenInputsSha256: digest(frozenBytes), gatesSha256: frozen.gatesSha256, fixtureManifestSha256: frozen.fixtureManifestSha256, scenes: manifest.scenes.map(scene => scene.id), servedModules: [] }
const sceneIds = new Set(manifest.scenes.map(scene => scene.id))
const plugin = {
  name: 'isolated-aec-browser-shadow-v2',
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (request.method === 'GET' && url.pathname === '/__aec-shadow/') {
          response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(page); return
        }
        if (request.method === 'GET' && url.pathname === '/__aec-shadow/config.json') {
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(config)); return
        }
        if (request.method === 'GET' && url.pathname.startsWith('/__aec-shadow/fixture/')) {
          const parts = url.pathname.split('/'), id = parts[3], file = parts[4]
          const scene = sceneIds.has(id) ? manifest.scenes.find(value => value.id === id) : null
          if (!scene || (file !== scene.referenceFile && file !== scene.nearFile)) throw new Error('Unknown fixture')
          const bytes = await readFile(join(output, 'fixtures', file))
          response.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' }); response.end(bytes); return
        }
        if (request.method === 'POST' && url.pathname.startsWith('/__aec-shadow/')) {
          const parts = url.pathname.split('/'), kind = parts[2], id = parts[3]
          if (!sceneIds.has(id) && !(kind.startsWith('lifecycle') && id === 'lifecycle-100')) throw new Error('Unknown scene')
          const chunks = []; let size = 0
          for await (const chunk of request) { size += chunk.length; if (size > 96 * 1024 * 1024) throw new Error('Upload too large'); chunks.push(chunk) }
          const bytes = Buffer.concat(chunks)
          if (kind === 'capture') {
            if (bytes.length < 12) throw new Error('Short capture header')
            const count = bytes.readUInt32LE(0), rate = bytes.readUInt32LE(4), channels = bytes.readUInt32LE(8)
            if (rate !== 48000 || channels !== 10 || count > 700 * 48000 || bytes.length !== 12 + count * channels * 4) throw new Error('Invalid capture shape')
            await atomicWrite(join(captures, `${id}.capture.f32`), bytes)
          } else if (kind === 'snapshots') {
            if (bytes.length < 24 || bytes.toString('ascii', 0, 4) !== 'AEC2') throw new Error('Invalid snapshot header')
            const count = bytes.readUInt32LE(4), rate = bytes.readUInt32LE(8), channels = bytes.readUInt32LE(12), samples = bytes.readUInt32LE(16)
            if (rate !== 48000 || channels !== 10 || samples !== 48000 || count > 20 || bytes.length !== 24 + count * 8 + count * channels * samples * 4) throw new Error('Invalid snapshot shape')
            await atomicWrite(join(captures, `${id}.snapshots.f32`), bytes)
          } else if (kind === 'metadata') {
            await atomicWrite(join(captures, `${id}.metadata.json`), JSON.stringify({ ...JSON.parse(bytes), provenanceSha256: digest(frozenBytes) }, null, 2))
          } else if (kind === 'cleanup') {
            await atomicWrite(join(captures, `${id}.cleanup.json`), JSON.stringify(JSON.parse(bytes), null, 2))
          } else if (kind === 'evidence') {
            await atomicWrite(join(captures, `${id}.evidence.json`), JSON.stringify(JSON.parse(bytes), null, 2))
          } else if (kind === 'lifecycle-probes') {
            if (bytes.length < 24 || bytes.toString('ascii', 0, 4) !== 'AECL') throw new Error('Invalid lifecycle probe header')
            const count = bytes.readUInt32LE(4), rate = bytes.readUInt32LE(8), channels = bytes.readUInt32LE(12), samples = bytes.readUInt32LE(16)
            if (rate !== 48000 || channels !== 4 || samples !== 19200 || count !== 100 || bytes.length !== 24 + count * channels * samples * 4) throw new Error('Invalid lifecycle probe shape')
            await atomicWrite(join(captures, `${id}.probes.f32`), bytes)
          } else if (kind === 'lifecycle') {
            await atomicWrite(join(captures, `${id}.json`), JSON.stringify(JSON.parse(bytes), null, 2))
          } else throw new Error('Unknown upload')
          response.writeHead(200); response.end('saved'); return
        }
        next()
      } catch (error) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(error instanceof Error ? error.message : String(error))
      }
    })
  },
}
const server = await createServer({ root: client, configFile: resolve(client, 'vite.config.ts'), cacheDir: join(captures, '.vite-cache'), plugins: [plugin], server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const port = server.httpServer.address().port
for (const url of [
  '/scripts/voice-robustness/aec-browser-shadow-v2/shadow-browser.mjs',
  '/scripts/voice-robustness/aec-browser-shadow-v2/shadow-aec-worklet.ts',
  '/scripts/voice-robustness/aec-browser-shadow-v2/shadow-policy-candidate.ts',
  '/scripts/voice-robustness/shared-selected-delay-return-v2.ts',
  '/scripts/voice-robustness/aec-browser-shadow-v2/shadow-reference-aligner.ts',
  '/scripts/voice-robustness/aec-browser-shadow-v2/shadow-capture-worklet.mjs',
  '/scripts/voice-robustness/aec-browser-shadow-v2/noop-vad-worker.mjs',
  '/src/lib/audio/smartnet.ts', '/src/lib/audio/smartnetWorker.ts', '/src/lib/audio/smartnetWorklet.ts',
]) {
  const transformed = await server.transformRequest(url)
  if (!transformed?.code) throw new Error(`Vite did not transform ${url}`)
  provenance.servedModules.push({ url, servedSha256: digest(Buffer.from(transformed.code)) })
}
await atomicWrite(join(captures, 'served-source.json'), JSON.stringify(provenance, null, 2))
await atomicWrite(join(captures, 'server.json'), JSON.stringify({ pid: process.pid, port, url: `http://127.0.0.1:${port}/__aec-shadow/`, plannedDurationSeconds: config.plannedDurationSeconds, lifecyclePlannedDurationSeconds: config.lifecyclePlannedDurationSeconds }, null, 2))
console.log(`AEC browser shadow v2: http://127.0.0.1:${port}/__aec-shadow/`)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await server.close(); process.exit(0) })

async function validateFrozen(value) {
  for (const [path, expected] of Object.entries(value.sources)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
  for (const [path, expected] of Object.entries(value.inputs)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
  if (digest(await readFile(resolve(repo, value.model.path))) !== value.model.sha256) throw new Error('Frozen model changed')
}
