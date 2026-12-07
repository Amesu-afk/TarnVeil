import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const output = join(repo, 'output/aec-browser-shadow-v1-20261130-resume')
const captures = join(output, 'full')
const frozenBytes = await readFile(join(output, 'frozen-inputs.json'))
const frozen = JSON.parse(frozenBytes)
const metadata = JSON.parse(await readFile(join(captures, 'soak-10m.metadata.json'), 'utf8'))
const snapshotBytes = await readFile(join(captures, 'soak-10m.snapshots.f32'))
if (snapshotBytes.toString('ascii', 0, 4) !== 'AEC1') throw new Error('Snapshot magic mismatch')
const count = snapshotBytes.readUInt32LE(4)
const rate = snapshotBytes.readUInt32LE(8)
const channels = snapshotBytes.readUInt32LE(12)
const samples = snapshotBytes.readUInt32LE(16)
if (rate !== 48000 || channels !== 9 || snapshotBytes.length !== 24 + count * 4 + count * channels * samples * 4) throw new Error('Snapshot shape mismatch')
const data = new Float32Array(snapshotBytes.buffer, snapshotBytes.byteOffset + 24 + count * 4, count * channels * samples)
const sourceOffset = metadata.sourceStartFrame - metadata.captureStartFrame

function lagScore(sent, decoded, lag, step) {
  const from = Math.max(0, lag)
  const to = Math.min(samples, samples + lag)
  let cross = 0
  let sentEnergy = 0
  let decodedEnergy = 0
  for (let index = from; index < to; index += step) {
    const a = sent[index - lag]
    const b = decoded[index]
    cross += a * b
    sentEnergy += a * a
    decodedEnergy += b * b
  }
  return cross / Math.max(Math.sqrt(sentEnergy * decodedEnergy), 1e-30)
}

function measure(snapshot) {
  const sent = data.subarray((snapshot * channels + 2) * samples, (snapshot * channels + 3) * samples)
  const decoded = data.subarray((snapshot * channels) * samples, (snapshot * channels + 1) * samples)
  const limit = 12000
  let coarse = { lag: 0, score: -Infinity }
  for (let lag = 0; lag <= limit; lag += 8) {
    const score = lagScore(sent, decoded, lag, 8)
    if (score > coarse.score) coarse = { lag, score }
  }
  let best = { lag: coarse.lag, score: coarse.score }
  for (let lag = Math.max(0, coarse.lag - 16); lag <= coarse.lag + 16; lag++) {
    const score = lagScore(sent, decoded, lag, 1)
    if (score > best.score) best = { lag, score }
  }
  const startFrame = snapshotBytes.readUInt32LE(24 + snapshot * 4)
  return {
    snapshot,
    startFrame,
    sourceSeconds: (startFrame + samples / 2 - sourceOffset) / 48000,
    lagSamples: best.lag,
    lagMs: best.lag / 48,
    correlation: best.score,
  }
}

const rows = Array.from({ length: count }, (_, index) => measure(index))
const endpointDrift = rows.at(-1).lagSamples - rows[0].lagSamples
const range = Math.max(...rows.map(row => row.lagSamples)) - Math.min(...rows.map(row => row.lagSamples))
const threshold = frozen.gates.hardGates.clock.maxDecodedReferenceLagDriftSamples
const result = {
  analysis: 'Post-inference reference-lag audit; frozen gates and captures unchanged.',
  scriptSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  frozenInputsSha256: digest(frozenBytes),
  snapshotsSha256: digest(snapshotBytes),
  metadataSha256: digest(await readFile(join(captures, 'soak-10m.metadata.json'))),
  search: { minimumLagSamples: 0, maximumLagSamples: 12000, coarseStride: 8, refineRadius: 16 },
  thresholdSamples: threshold,
  endpointDriftSamples: endpointDrift,
  rangeSamples: range,
  gatePass: Math.abs(endpointDrift) <= threshold,
  rows,
}
await atomicWrite(join(captures, 'reference-lag-audit.json'), JSON.stringify(result, null, 2))
await atomicWrite(join(captures, 'reference-lag-audit.md'), [
  '# Decoded reference lag audit', '',
  `Endpoint drift: **${endpointDrift} samples**; range: **${range} samples**; gate ≤ ${threshold}: **${result.gatePass ? 'PASS' : 'FAIL'}**.`, '',
  '| Source time, s | Lag, samples | Lag, ms | Correlation |', '|---:|---:|---:|---:|',
  ...rows.map(row => `| ${row.sourceSeconds.toFixed(3)} | ${row.lagSamples} | ${row.lagMs.toFixed(3)} | ${row.correlation.toFixed(6)} |`), '',
  'Search is restricted to non-negative lag because sent and decoded reference share one AudioContext and decoded media cannot lead the sent source. This corrects silent-alias selection only; it does not alter any gate.',
].join('\n'))
console.log(JSON.stringify({ endpointDriftSamples: endpointDrift, rangeSamples: range, gatePass: result.gatePass, rows }, null, 2))
