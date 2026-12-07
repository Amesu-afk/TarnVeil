import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const root = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const chrome = process.env.SHADOW_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const batchSize = 10, batches = 10
const sleep = ms => new Promise(r => setTimeout(r, ms))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const run = (file, args, env = {}) => new Promise((resolveRun, reject) => {
  const child = spawn(process.execPath, [join(scripts, file), ...args], {
    cwd: repo, stdio: 'inherit', env: { ...process.env, ...env },
  })
  child.on('error', reject)
  child.on('exit', code => resolveRun(code ?? 1))
})

const reports = []
for (let batch = 1; batch <= batches; batch++) {
  const dir = join(root, `lifecycle-batch-${batch}`)
  await mkdir(dir, { recursive: true })
  const server = spawn(process.execPath, [join(scripts, 'serve-shadow.mjs'), '--captures', dir], {
    cwd: repo, stdio: 'ignore', env: { ...process.env, SHADOW_BATCHED: '1' },
  })
  let ready = false
  for (let attempt = 0; attempt < 200; attempt++) {
    if (server.exitCode !== null) throw new Error(`Batch ${batch}: server exited ${server.exitCode}`)
    if (await readFile(join(dir, 'server.json')).then(() => true, () => false)) { ready = true; break }
    await sleep(100)
  }
  if (!ready) throw new Error(`Batch ${batch}: server startup timeout`)
  let code
  try {
    code = await run('run-browser-shadow.mjs', ['--captures', dir, '--lifecycle'], {
      SHADOW_CHROME: chrome,
      SHADOW_LIFECYCLE_START: String((batch - 1) * batchSize),
      SHADOW_LIFECYCLE_COUNT: String(batchSize),
    })
  } finally {
    server.kill('SIGTERM')
    await Promise.race([new Promise(r => server.once('exit', r)), sleep(5000)])
    if (server.exitCode === null) server.kill('SIGKILL')
  }
  const resultPath = join(dir, 'playwright-result.json')
  const result = JSON.parse(await readFile(resultPath, 'utf8'))
  const summary = result.result?.summary?.lifecycle
  reports.push({ batch, code, complete: summary?.complete ?? false, cycles: summary?.cycles?.length ?? 0, failures: summary?.failures?.length ?? 0 })
  console.log(JSON.stringify(reports.at(-1)))
  if (code !== 0 || !summary?.complete) throw new Error(`Batch ${batch} failed; see ${dir}`)
}

const cycles = [], probes = []
for (let batch = 1; batch <= batches; batch++) {
  const dir = join(root, `lifecycle-batch-${batch}`)
  const id = `lifecycle-${batch * batchSize}`
  const report = JSON.parse(await readFile(join(dir, id + '.json'), 'utf8'))
  if (!report.complete || report.cycles.length !== batchSize) throw new Error(`Batch ${batch} incomplete`)
  const bytes = await readFile(join(dir, id + '.probes.f32'))
  if (bytes.toString('ascii', 0, 4) !== 'AECL') throw new Error(`Batch ${batch} probe header`)
  const count = bytes.readUInt32LE(4), channels = bytes.readUInt32LE(12), samples = bytes.readUInt32LE(16)
  if (count !== batchSize || channels !== 4 || samples !== 19200) throw new Error(`Batch ${batch} probe shape`)
  cycles.push(...report.cycles)
  probes.push(Buffer.from(bytes.subarray(24)))
}
if (cycles.length !== 100 || cycles.some((row, index) => row.cycle !== index + 1)) throw new Error('Merged cycle clock mismatch')
const merged = Buffer.concat([Buffer.alloc(24), ...probes])
merged.write('AECL', 0, 'ascii')
merged.writeUInt32LE(100, 4); merged.writeUInt32LE(48000, 8); merged.writeUInt32LE(4, 12); merged.writeUInt32LE(19200, 16); merged.writeUInt32LE(0, 20)
const outDir = join(root, 'lifecycle')
await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, 'lifecycle-100.json'), JSON.stringify({
  complete: true, cycles, probes: 100,
  failures: cycles.flatMap(row => row.runtimeFailure ? [{ cycle: row.cycle, error: row.runtimeFailure }] : []),
  batching: { batches, batchSize, harnessPatch: 'bounded-memory batching, per-cycle dispose preserved', reports },
}, null, 2) + '\n')
await writeFile(join(outDir, 'lifecycle-100.probes.f32'), merged)
console.log(JSON.stringify({ complete: true, cycles: cycles.length, probesSha256: sha(merged), reports }))
