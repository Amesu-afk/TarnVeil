import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { cpus, platform } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav } from '../wav.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')

if (process.features.typescript !== 'transform') {
  const again = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(again.status ?? 1)
}

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

function argument(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}

const scene = argument('scene', 'direct-80ms')
const warmupBlocks = Number(argument('warmup-blocks', '2000'))
const measureBlocks = Number(argument('blocks', '8000'))
const rounds = Number(argument('rounds', '3'))
const output = argument('out', null)
if (![warmupBlocks, measureBlocks, rounds].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid benchmark size')

const audioDirectory = argument('audio-dir', resolve(REPO, 'output/voice-robustness-20261018/echo'))
const stem = resolve(audioDirectory, `p230-from-p225-${scene}-`)
const referenceBytes = await readFile(`${stem}reference.wav`)
const inputBytes = await readFile(`${stem}input.wav`)
const reference = readWav(referenceBytes).samples
const incoming = readWav(inputBytes).samples
const sourceBlocks = Math.floor(reference.length / 480)
if (sourceBlocks < 1 || incoming.length !== reference.length) throw new Error('Invalid aligned benchmark audio')
const referenceBlocks = Array.from({ length: sourceBlocks }, (_, block) => reference.subarray(block * 480, block * 480 + 480))
const incomingBlocks = Array.from({ length: sourceBlocks }, (_, block) => incoming.subarray(block * 480, block * 480 + 480))

const { LinearReturnEcho: Original } = await import('./shared-selected-delay-return-v2.ts')
const { LinearReturnEcho: Optimized } = await import('./shared-selected-delay-return-v2-optimized.ts')

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

async function run(Implementation, order) {
  const filter = new Implementation()
  const referenceBlock = new Float32Array(480)
  const incomingBlock = new Float32Array(480)
  const outputBlock = new Float32Array(480)
  for (let block = 0; block < warmupBlocks; block++) {
    const source = block % sourceBlocks
    referenceBlock.set(referenceBlocks[source]); incomingBlock.set(incomingBlocks[source])
    filter.process(referenceBlock, incomingBlock, outputBlock)
  }
  const timings = new Float64Array(measureBlocks)
  let checksum = 0
  for (let block = 0; block < measureBlocks; block++) {
    const source = block % sourceBlocks
    referenceBlock.set(referenceBlocks[source]); incomingBlock.set(incomingBlocks[source])
    const started = performance.now()
    filter.process(referenceBlock, incomingBlock, outputBlock)
    timings[block] = performance.now() - started
    checksum += outputBlock[block % 480]
  }
  const sorted = Float64Array.from(timings).sort()
  return {
    order,
    p50Ms: percentile(sorted, .5),
    p95Ms: percentile(sorted, .95),
    p99Ms: percentile(sorted, .99),
    maxMs: sorted[sorted.length - 1],
    checksum,
    delaySamples: filter.delaySamples,
    updates: filter.updates,
    selectedBlocks: filter.selectedBlocks,
    uncertainBlocks: filter.uncertainBlocks,
    rejectedDelayMoves: filter.rejectedDelayMoves,
    lower: filter.lower,
    upper: filter.upper,
    removedPower: filter.removedPower,
    coldLocked: filter.coldLocked,
    coldConfirmed: filter.coldConfirmed,
    coldStats: filter.coldStats,
  }
}

const results = []
for (let round = 0; round < rounds; round++) {
  const order = round % 2 === 0 ? ['original', 'optimized'] : ['optimized', 'original']
  for (const name of order) {
    const result = await run(name === 'original' ? Original : Optimized, order.indexOf(name) + 1)
    results.push({ round, implementation: name, ...result })
  }
}

function summarize(implementation) {
  const rows = results.filter(row => row.implementation === implementation)
  const median = key => rows.map(row => row[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)]
  const worst = key => Math.max(...rows.map(row => row[key]))
  const p95Ms = median('p95Ms'), p99Ms = median('p99Ms')
  return {
    rounds: rows.length,
    p50Ms: median('p50Ms'),
    p95Ms,
    p99Ms,
    maxMs: worst('maxMs'),
    worstRoundP95Ms: worst('p95Ms'),
    worstRoundP99Ms: worst('p99Ms'),
    candidateOnlyGate: p95Ms <= 3 && p99Ms <= 5,
    plusGuard100us: { p95Ms: p95Ms + .1, p99Ms: p99Ms + .1, gate: p95Ms + .1 <= 3 && p99Ms + .1 <= 5 },
    plusGuard200us: { p95Ms: p95Ms + .2, p99Ms: p99Ms + .2, gate: p95Ms + .2 <= 3 && p99Ms + .2 <= 5 },
    countersExactAcrossRounds: rows.every(row => row.delaySamples === rows[0].delaySamples && row.updates === rows[0].updates && row.selectedBlocks === rows[0].selectedBlocks && row.uncertainBlocks === rows[0].uncertainBlocks && row.rejectedDelayMoves === rows[0].rejectedDelayMoves && row.coldLocked === rows[0].coldLocked && row.coldConfirmed === rows[0].coldConfirmed && JSON.stringify(row.coldStats) === JSON.stringify(rows[0].coldStats) && row.removedPower === rows[0].removedPower),
  }
}

const original = summarize('original')
const optimized = summarize('optimized')
const paired = row => results.find(other => other.round === row.round && other.implementation === 'optimized')
const parity = {
  delaySamples: results.filter(row => row.implementation === 'original').every(row => row.delaySamples === paired(row).delaySamples),
  updates: results.filter(row => row.implementation === 'original').every(row => row.updates === paired(row).updates),
  selectedBlocks: results.filter(row => row.implementation === 'original').every(row => row.selectedBlocks === paired(row).selectedBlocks),
  uncertainBlocks: results.filter(row => row.implementation === 'original').every(row => row.uncertainBlocks === paired(row).uncertainBlocks),
  rejectedDelayMoves: results.filter(row => row.implementation === 'original').every(row => row.rejectedDelayMoves === paired(row).rejectedDelayMoves),
  coldTelemetry: results.filter(row => row.implementation === 'original').every(row => row.coldLocked === paired(row).coldLocked && row.coldConfirmed === paired(row).coldConfirmed && JSON.stringify(row.coldStats) === JSON.stringify(paired(row).coldStats)),
  removedPowerWithin2e7: results.filter(row => row.implementation === 'original').every(row => Math.abs(row.removedPower - paired(row).removedPower) <= 2e-7),
}

const report = {
  schema: 'aec-v2-policy-cpu-benchmark-v1',
  policy: 'shared-selected-delay-return-v2-optimized',
  createdAtUtc: new Date().toISOString(),
  researchOnly: true,
  productionModified: false,
  modelWeightsModified: false,
  adaptiveFilterCount: 3,
  scene,
  audio: {
    referenceSha256: createHash('sha256').update(referenceBytes).digest('hex'),
    inputSha256: createHash('sha256').update(inputBytes).digest('hex'),
    sourceBlocks,
    sourceSeconds: reference.length / 48000,
  },
  environment: { node: process.version, platform: platform(), cpu: cpus()[0]?.model ?? null, logicalCpus: cpus().length },
  protocol: { sampleRate: 48000, hopSamples: 480, warmupBlocks, measureBlocks, rounds, orderAlternated: true, timer: 'performance.now' },
  original,
  optimized,
  parityCounters: parity,
  results,
  boundary: 'Node CPU microbenchmark on one development machine. It is not a browser AudioWorklet deadline, device, or full-call certification. The +0.1/+0.2 ms rows are additive headroom estimates for the separately measured residual guard, not a combined implementation benchmark.',
}

const json = JSON.stringify(report, null, 2) + '\n'
if (output) {
  const path = resolve(output)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, json)
}
console.log(json)
