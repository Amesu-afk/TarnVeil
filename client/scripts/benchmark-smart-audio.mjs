import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import * as ort from 'onnxruntime-web/wasm'

const assets = process.argv[2] ? resolve(process.argv[2]) : resolve('gtcrn-assets')
const measuredFrames = Number.parseInt(process.argv[3] ?? '300', 10)
const warmupFrames = 30
if (!Number.isFinite(measuredFrames) || measuredFrames < 10) {
  throw new Error('frame count must be at least 10')
}

ort.env.wasm.wasmPaths = pathToFileURL(
  join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/',
).href
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'

const gtcrn = await ort.InferenceSession.create(await readFile(join(assets, 'gtcrn_simple.onnx')))
const nearField = await ort.InferenceSession.create(await readFile(join(assets, 'nearfield_refiner.onnx')))
const rnnoiseFactory = (await import(pathToFileURL(join(assets, 'rnnoise.mjs')).href)).default
const rnnoise = await rnnoiseFactory({ locateFile: (name) => join(assets, name) })
const rnnoiseFrame = rnnoise._rnnoise_get_frame_size()
const rnnoiseState = rnnoise._rnnoise_create(0)
const rnnoiseInput = rnnoise._malloc(rnnoiseFrame * Float32Array.BYTES_PER_ELEMENT)
const rnnoiseOutput = rnnoise._malloc(rnnoiseFrame * Float32Array.BYTES_PER_ELEMENT)
let rnnoisePendingSamples = 0
let conv = new Float32Array(2 * 1 * 16 * 16 * 33)
let tra = new Float32Array(2 * 3 * 1 * 1 * 16)
let inter = new Float32Array(2 * 1 * 33 * 16)
let hidden = new Float32Array(2 * 1 * 144)
const times = []

for (let frame = 0; frame < warmupFrames + measuredFrames; frame++) {
  const mix = new Float32Array(257 * 2)
  for (let i = 0; i < mix.length; i++) {
    mix[i] = Math.sin((frame * mix.length + i) * 0.013) * 0.08
  }
  const started = performance.now()
  rnnoisePendingSamples += 768
  while (rnnoisePendingSamples >= rnnoiseFrame) {
    const inputOffset = rnnoiseInput >> 2
    for (let i = 0; i < rnnoiseFrame; i++) {
      rnnoise.HEAPF32[inputOffset + i] = Math.sin((frame * rnnoiseFrame + i) * 0.019) * 3200
    }
    rnnoise._rnnoise_process_frame(rnnoiseState, rnnoiseOutput, rnnoiseInput)
    rnnoisePendingSamples -= rnnoiseFrame
  }
  const base = await gtcrn.run({
    mix: new ort.Tensor('float32', mix, [1, 257, 1, 2]),
    conv_cache: new ort.Tensor('float32', conv, [2, 1, 16, 16, 33]),
    tra_cache: new ort.Tensor('float32', tra, [2, 3, 1, 1, 16]),
    inter_cache: new ort.Tensor('float32', inter, [2, 1, 33, 16]),
  })
  conv = base.conv_cache_out.data
  tra = base.tra_cache_out.data
  inter = base.inter_cache_out.data
  const refined = await nearField.run({
    mixture_spec: new ort.Tensor('float32', mix, [1, 257, 2]),
    safe_spec: new ort.Tensor('float32', base.enh.data, [1, 257, 2]),
    hidden: new ort.Tensor('float32', hidden, [2, 1, 144]),
  })
  hidden = refined.hidden_out.data
  const elapsed = performance.now() - started
  if (frame >= warmupFrames) times.push(elapsed)
}

times.sort((a, b) => a - b)
const percentile = (fraction) => times[Math.min(times.length - 1, Math.floor(times.length * fraction))]
const result = {
  assets,
  frames: measuredFrames,
  frame_budget_ms: 16,
  stages: ['RNNoise 48 kHz', 'GTCRN 16 kHz', 'near-field refiner'],
  mean_ms: times.reduce((sum, value) => sum + value, 0) / times.length,
  p50_ms: percentile(0.50),
  p95_ms: percentile(0.95),
  p99_ms: percentile(0.99),
  max_ms: times[times.length - 1],
}
console.log(JSON.stringify(result, null, 2))
if (result.p95_ms > result.frame_budget_ms) process.exitCode = 2
