import * as ort from 'onnxruntime-web/wasm'
import {
  SMARTNET_BINS,
  SMARTNET_FINE_BINS,
  SMARTNET_HOP,
  SMARTNET_RATE,
  SMARTNET_SUBFRAMES,
  SMARTNET_SUBFRAME_DELAY,
  SmartNetMultiresStft,
} from '../../src/lib/audio/smartnetDsp'
import { SmartNetQuietProtection } from '../../src/lib/audio/smartnetQuietProtection'
import { SmartNetPauseProtection } from '../../src/lib/audio/smartnetPauseProtection'

export const AEC_SHADOW_TAIL_SAMPLES = 48_000
export const AEC_SHADOW_VAD_FRAME_SAMPLES = 1_536
export const AEC_SHADOW_VAD_CONTEXT_SAMPLES = 64
export const AEC_SHADOW_VAD_INPUT_STRIDE = 3
export const AEC_SHADOW_VAD_FIXED_GAIN = 8

export interface ShadowSmartNetRender {
  samples: Float32Array
  inputSamples: number
  renderedSamples: number
  blocks: number
  synthesisDelaySamples: number
  speechPositiveFrames: number
  speechProbabilityMin: number
  speechProbabilityMax: number
  inferenceP50Ms: number | null
  inferenceP95Ms: number | null
  inferenceP99Ms: number | null
  inferenceMaxMs: number | null
  vadP95Ms: number | null
  vadP99Ms: number | null
  pauseStats: Record<string, unknown>
}

function percentile(sorted: number[], fraction: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)]
}

function validated(tensor: ort.Tensor | undefined, length: number, name: string): Float32Array {
  const data = tensor?.data
  if (!(data instanceof Float32Array) || data.length !== length || !data.every(Number.isFinite)) {
    throw new Error(`Invalid current SmartNet output: ${name}`)
  }
  return data
}

function hiddenSize(session: ort.InferenceSession): number {
  const metadata = session.inputMetadata[session.inputNames.indexOf('hidden')]
  const shape = metadata && 'shape' in metadata ? metadata.shape : undefined
  const width = Array.isArray(shape) ? shape.at(-1) : undefined
  if (typeof width !== 'number' || width <= 0) throw new Error('Current SmartNet graph did not declare hidden width')
  return width
}

export function configureShadowRuntime(ortDirectoryUrl: string): void {
  ort.env.wasm.wasmPaths = ortDirectoryUrl
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
}

export async function createShadowSessions(modelBytes: Uint8Array, vadBytes: Uint8Array): Promise<{
  smartnet: ort.InferenceSession
  vad: ort.InferenceSession
}> {
  const options = { executionProviders: ['wasm'] as ('wasm')[], graphOptimizationLevel: 'all' as const }
  const smartnet = await ort.InferenceSession.create(modelBytes, options)
  try {
    const vad = await ort.InferenceSession.create(vadBytes, options)
    try {
      const width = hiddenSize(smartnet)
      const silence = new Float32Array(SMARTNET_HOP)
      const spectrum = new Float32Array(SMARTNET_BINS * 2)
      const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
      let state: Float32Array = new Float32Array(width)
      let previous: Float32Array = new Float32Array(SMARTNET_BINS)
      const framer = new SmartNetMultiresStft()
      const guard = new SmartNetQuietProtection('protect12-bounded-v1')
      const produced = new Float32Array(SMARTNET_HOP)
      // Same paid initialization count as the production Worker. States are local
      // and discarded; these probes never become a scene's acoustic history.
      for (let i = 0; i < 5; i++) {
        framer.analyze(silence, spectrum, fine)
        const output = await smartnet.run({
          spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
          fine_spectrum: new ort.Tensor('float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
          hidden: new ort.Tensor('float32', state, [1, 1, width]),
          previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
        }, ['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'])
        state = validated(output.hidden_out, width, 'hidden_out')
        previous = validated(output.log_magnitude_out, SMARTNET_BINS, 'log_magnitude_out')
        const enhanced = validated(output.enhanced, SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2, 'enhanced')
        validated(output.auxiliary_logits, 3, 'auxiliary_logits')
        guard.apply(fine, enhanced)
        framer.synthesize(enhanced, produced)
      }
      let vadState: Float32Array = new Float32Array(256)
      const vadInput = new Float32Array(AEC_SHADOW_VAD_CONTEXT_SAMPLES + 512)
      for (let i = 0; i < 3; i++) {
        const output = await vad.run({
          input: new ort.Tensor('float32', vadInput, [1, AEC_SHADOW_VAD_CONTEXT_SAMPLES + 512]),
          state: new ort.Tensor('float32', vadState, [2, 1, 128]),
          sr: new ort.Tensor('int64', new BigInt64Array([16_000n]), []),
        })
        const probability = Number(output[vad.outputNames[0]].data[0])
        const updated = output[vad.outputNames[1]].data
        if (!Number.isFinite(probability) || !(updated instanceof Float32Array) || updated.length !== 256 || !updated.every(Number.isFinite)) {
          throw new Error('Invalid current Silero warmup output')
        }
        vadState = updated
      }
      return { smartnet, vad }
    } catch (error) {
      await vad.release()
      throw error
    }
  } catch (error) {
    await smartnet.release()
    throw error
  }
}

/**
 * Offline replay of the CURRENT neural stage: v54-clicks graph, actual client
 * multires STFT/synthesis, protect12-bounded-v1 and pauseSuppression:true with
 * the existing SmartNet auxiliary head plus the existing Silero VAD.
 * It does not emulate AudioWorklet scheduling, codec or network.
 */
export async function renderCurrentSmartNet(
  input: Float32Array,
  smartnet: ort.InferenceSession,
  vad: ort.InferenceSession,
): Promise<ShadowSmartNetRender> {
  if (!input.every(Number.isFinite)) throw new Error('Current SmartNet received non-finite input')
  const width = hiddenSize(smartnet)
  const total = Math.ceil((input.length + AEC_SHADOW_TAIL_SAMPLES) / SMARTNET_HOP) * SMARTNET_HOP
  const padded = new Float32Array(total)
  padded.set(input)
  const framer = new SmartNetMultiresStft()
  const guard = new SmartNetQuietProtection('protect12-bounded-v1')
  const pause = new SmartNetPauseProtection(.5, false, true, true)
  const spectrum = new Float32Array(SMARTNET_BINS * 2)
  const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
  const produced = new Float32Array(SMARTNET_HOP)
  const modelPcm = new Float32Array(total)
  const inferenceTimes: number[] = []
  const speechProbabilities: number[] = []
  let state: Float32Array = new Float32Array(width)
  let previous: Float32Array = new Float32Array(SMARTNET_BINS)
  const blocks = total / SMARTNET_HOP

  for (let sequence = 0; sequence < blocks; sequence++) {
    const at = sequence * SMARTNET_HOP
    framer.analyze(padded.subarray(at, at + SMARTNET_HOP), spectrum, fine)
    const started = performance.now()
    const output = await smartnet.run({
      spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
      fine_spectrum: new ort.Tensor('float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
      hidden: new ort.Tensor('float32', state, [1, 1, width]),
      previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
    }, ['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'])
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Current SmartNet timer failed')
    inferenceTimes.push(elapsed)
    state = validated(output.hidden_out, width, 'hidden_out')
    previous = validated(output.log_magnitude_out, SMARTNET_BINS, 'log_magnitude_out')
    const enhanced = validated(output.enhanced, SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2, 'enhanced')
    const logits = validated(output.auxiliary_logits, 3, 'auxiliary_logits')
    const probability = 1 / (1 + Math.exp(-logits[0]))
    if (!Number.isFinite(probability)) throw new Error('Invalid current SmartNet speech probability')
    speechProbabilities.push(probability)
    guard.apply(fine, enhanced)
    framer.synthesize(enhanced, produced)
    modelPcm.set(produced, at)
  }
  if (!modelPcm.every(Number.isFinite)) throw new Error('Current SmartNet synthesis produced non-finite audio')

  let vadState: Float32Array = new Float32Array(256)
  let context = new Float32Array(AEC_SHADOW_VAD_CONTEXT_SAMPLES)
  const vadTimes: number[] = []
  const vadFrames = Math.ceil(total / AEC_SHADOW_VAD_FRAME_SAMPLES)
  for (let sequence = 0; sequence < vadFrames; sequence++) {
    const at = sequence * AEC_SHADOW_VAD_FRAME_SAMPLES
    const frame = new Float32Array(AEC_SHADOW_VAD_FRAME_SAMPLES)
    frame.set(padded.subarray(at, at + AEC_SHADOW_VAD_FRAME_SAMPLES))
    const classifier = new Float32Array(512)
    for (let i = 0; i < 512; i++) {
      classifier[i] = Math.max(-1, Math.min(1, frame[i * AEC_SHADOW_VAD_INPUT_STRIDE] * AEC_SHADOW_VAD_FIXED_GAIN))
    }
    const vadInput = new Float32Array(AEC_SHADOW_VAD_CONTEXT_SAMPLES + 512)
    vadInput.set(context)
    vadInput.set(classifier, AEC_SHADOW_VAD_CONTEXT_SAMPLES)
    const started = performance.now()
    const output = await vad.run({
      input: new ort.Tensor('float32', vadInput, [1, AEC_SHADOW_VAD_CONTEXT_SAMPLES + 512]),
      state: new ort.Tensor('float32', vadState, [2, 1, 128]),
      sr: new ort.Tensor('int64', new BigInt64Array([16_000n]), []),
    })
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Current Silero timer failed')
    vadTimes.push(elapsed)
    const probability = Number(output[vad.outputNames[0]].data[0])
    const updated = output[vad.outputNames[1]].data
    if (!Number.isFinite(probability) || probability < 0 || probability > 1
      || !(updated instanceof Float32Array) || updated.length !== 256 || !updated.every(Number.isFinite)) {
      throw new Error('Invalid current Silero output')
    }
    pause.observeVad(probability, sequence)
    vadState = updated
    context = vadInput.slice(-AEC_SHADOW_VAD_CONTEXT_SAMPLES)
  }

  for (let sequence = 0; sequence < speechProbabilities.length; sequence++) {
    pause.observeSmartNet(speechProbabilities[sequence], sequence)
  }
  if (pause.failed) throw new Error(`Current pause gate failed: ${pause.failed}`)
  if (pause.vadStatus !== 'active') throw new Error('Current pause gate VAD is not active')

  const aligned = modelPcm.subarray(SMARTNET_SUBFRAME_DELAY, SMARTNET_SUBFRAME_DELAY + input.length)
  const samples = new Float32Array(input.length)
  // All classifier evidence through the zero tail is available before this
  // offline envelope replay. This matches the completed decision envelope, not
  // a claim about realtime Worker/Worklet deadlines.
  pause.render(aligned, samples, 0, false)
  if (!samples.every(Number.isFinite)) throw new Error('Current pause gate produced non-finite audio')
  const pauseStats = pause.stats()
  if (pauseStats.failure !== null || pauseStats.vadState !== 'active') throw new Error('Current pause gate final state is unhealthy')
  if (Number(pauseStats.unknownSamples) !== 0 || Number(pauseStats.fallbackSamples) !== 0) {
    throw new Error('Current pause gate replay contains unknown/fallback samples')
  }

  const sortedInference = inferenceTimes.slice().sort((a, b) => a - b)
  const sortedVad = vadTimes.slice().sort((a, b) => a - b)
  return {
    samples,
    inputSamples: input.length,
    renderedSamples: samples.length,
    blocks,
    synthesisDelaySamples: SMARTNET_SUBFRAME_DELAY,
    speechPositiveFrames: speechProbabilities.filter(value => value >= .1).length,
    speechProbabilityMin: Math.min(...speechProbabilities),
    speechProbabilityMax: Math.max(...speechProbabilities),
    inferenceP50Ms: percentile(sortedInference, .5),
    inferenceP95Ms: percentile(sortedInference, .95),
    inferenceP99Ms: percentile(sortedInference, .99),
    inferenceMaxMs: sortedInference.at(-1) ?? null,
    vadP95Ms: percentile(sortedVad, .95),
    vadP99Ms: percentile(sortedVad, .99),
    pauseStats,
  }
}

export const AEC_SHADOW_CURRENT_RATE = SMARTNET_RATE
