// Independent architecture comparison on known public development recordings.
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { readWav, writeWav } from '../wav.mjs'
import { atomicWrite, digest, loadProgress, saveProgress } from './checkpoint.mjs'
import { calibrationProbe, loadDeepFilter, measureFixedDelay } from './deepfilter-offline.mjs'

const [labArg, outArg] = process.argv.slice(2)
if (!labArg || !outArg) throw Error('Usage: compare-overlap-deepfilter.mjs LAB OUTPUT')
const lab = resolve(labArg), root = resolve(outArg)
const manifestBytes = await readFile(resolve(lab, 'voice-production-ab-20261023/cases.json'))
const manifest = JSON.parse(manifestBytes)
const baselineBytes = await readFile(resolve(lab, 'voice-production-ab-20261023/comparison-results.json'))
const baseline = JSON.parse(baselineBytes), expectedModel = '622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
if (digest(await readFile('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')) !== expectedModel) throw Error('Current model changed')
const df = await loadDeepFilter(), probe = calibrationProbe()
const bypassCalibration = measureFixedDelay(probe, df.process(probe, 0).output)
const calibration = measureFixedDelay(probe, df.process(probe, 1).output, 10 ** (-1 / 20))
const directCalibration = measureFixedDelay(probe, df.process(probe, 1, false).output, 10 ** (-1 / 20))
const secondCalibration = measureFixedDelay(probe, df.process(probe, 2).output, 10 ** (-2 / 20))
if (calibration.delay !== secondCalibration.delay || calibration.delay - directCalibration.delay !== bypassCalibration.delay) throw Error('Inconsistent enabled-model delay')
const worklet95 = df.process(probe, 95).output, direct95 = df.process(probe, 95, false).output
let directWorkletMaximumDifference = 0
for (let i = 0; i < probe.length; i++) directWorkletMaximumDifference = Math.max(directWorkletMaximumDifference,
  Math.abs(worklet95[i + calibration.delay] - direct95[i + directCalibration.delay]))
if (directWorkletMaximumDifference > 1e-7) throw Error('Full95dB Worklet/frame mismatch')
const zero = df.process(new Float32Array(12347), 95)
if (!zero.output.every(x => x === 0)) throw Error('Zero input created audio')
const identity = {
  model: 'shipped-deepfilternet3-95db-worklet', modelSha256: digest(df.modelBytes), wasmSha256: digest(df.wasmBytes),
  vendorSha256: digest(df.vendor), mainModelSha256: expectedModel, manifestSha256: digest(manifestBytes),
  baselineSha256: digest(baselineBytes), runnerSha256: digest(await readFile(new URL(import.meta.url))),
  helperSha256: digest(await readFile(new URL('./deepfilter-offline.mjs', import.meta.url))), calibration,
}
await mkdir(root, { recursive: true })
const rows = await loadProgress(root, identity), done = new Set(rows.map(r => r.id))
await atomicWrite(resolve(root, 'plan-before-evaluation.json'), JSON.stringify({
  ...identity, directCalibration, bypassCalibration, secondCalibration, directWorkletMaximumDifference,
  workletQueueSamples: calibration.delay - directCalibration.delay,
  exactZeroControl: true, suppressionDb: 95, scenes: manifest.cases.length,
  definition: 'DFN3 alone versus accepted repair1600 plus its frozen speech-protected pause envelope. No additional click suppressor. Both before leveler, comfort noise, capture AEC, codec and network.',
  alignment: 'Separate broadband probe at1/2dB; fixed known attenuation floor reconstructs its stationary middle at one common delay. At0dB the native model bypasses its1440-sample internal delay, so bypass delay alone is invalid. At95dB direct-frame/Worklet outputs also match. No fitting to evaluated speech targets.',
  gates: { overlapMedianFullErrorRmsGainMinDb: 1, overlapP10RegressionMaxDb: .2, cleanWholeRegressionMaxDb: .2, clean100msRegressionMaxDb: 1, quietWholeMixtureRegressionMaxDb: .2 },
  boundary: 'All68 scenes are already exposed development. No new holdout, voice enrollment, microphone, app wiring or deployment. Simulated Worklet quanta use actual shipped WASM; not browser scheduling or physical latency.',
}, null, 2))
console.log(JSON.stringify({ calibration, directCalibration, cases: manifest.cases.length }))
for (const scene of manifest.cases) {
  if (done.has(scene.id)) continue
  global.gc?.()
  const record = baseline.rows.find(r => r.id === scene.id)
  const inputBytes = await readFile(scene.input), beforePath = resolve(lab, 'voice-production-ab-20261023/candidate-full', scene.id + '.wav')
  if (digest(inputBytes) !== record.hashes.input || digest(await readFile(beforePath)) !== record.hashes.C) throw Error('Baseline/source changed')
  const { samples, sampleRate } = readWav(inputBytes)
  if (sampleRate !== 48000) throw Error('Wrong sample rate')
  const result = df.process(samples, 95)
  const aligned = result.output.slice(calibration.delay, calibration.delay + samples.length)
  if (aligned.length !== samples.length) throw Error('Truncated tail')
  const bytes = writeWav(aligned, 48000); await atomicWrite(resolve(root, scene.id + '.wav'), bytes)
  const times = result.times.filter(t => t > .1).sort((a, b) => a - b)
  rows.push({ id: scene.id, inputSha256: digest(inputBytes), baselineFile: beforePath, baselineSha256: record.hashes.C,
    sha256: digest(bytes), samples: aligned.length, totalComputeMs: result.times.reduce((a, b) => a + b, 0),
    inferenceContainingQuantumP95Ms: times[Math.floor(times.length * .95)], maximumQuantumMs: Math.max(...result.times) })
  await saveProgress(root, identity, rows)
  console.log(JSON.stringify({ id: scene.id, done: rows.length, total: manifest.cases.length, computeMs: rows.at(-1).totalComputeMs }))
}
await atomicWrite(resolve(root, 'run.json'), JSON.stringify({ ...identity, complete: rows.length === manifest.cases.length, rows }, null, 2))
