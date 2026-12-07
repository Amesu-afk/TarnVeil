import * as ort from 'onnxruntime-web/wasm'
import {
  SMARTNET_BINS,
  SMARTNET_FINE_BINS,
  SMARTNET_FRAME,
  SMARTNET_HOP,
  SMARTNET_RATE,
  SMARTNET_SUBFRAMES,
  SMARTNET_SUBFRAME_DELAY,
  SmartNetMultiresStft,
  SmartNetStft,
} from '../../src/lib/audio/smartnetDsp'
import { SmartNetQuietProtection } from '../../src/lib/audio/smartnetQuietProtection'
import { SmartNetPauseProtection } from '../../src/lib/audio/smartnetPauseProtection'
import { EchoRestorationV2, AEC_V2_LEGACY_ALIGNMENT_SAMPLES, AEC_V2_MULTIRES_ALIGNMENT_SAMPLES } from './echo-restoration-v2'
import type { AecRestoreEvidence, EchoRestorationStats } from './echo-restoration-v2'
import type { ShadowSmartNetRender } from './aec-shadow-current-smartnet'

export { configureShadowRuntime, createShadowSessions } from './aec-shadow-current-smartnet'

export const AEC_SHADOW_TAIL_SAMPLES = 48_000
export const AEC_SHADOW_VAD_FRAME_SAMPLES = 1_536
export const AEC_SHADOW_VAD_CONTEXT_SAMPLES = 64
export const AEC_SHADOW_VAD_INPUT_STRIDE = 3
export const AEC_SHADOW_VAD_FIXED_GAIN = 8

export interface ShadowSmartNetRenderV2 extends ShadowSmartNetRender {
  multires: boolean
  restoration: EchoRestorationStats | null
}

/** All three streams share the same source clock after the fixed AEC bridge. */
export interface ShadowSmartNetSidechainV2 {
  aec: Float32Array
  rawMic: Float32Array
  reference: Float32Array
  evidence: ArrayLike<AecRestoreEvidence>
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

function validateSidechain(input: Float32Array, sidechain: ShadowSmartNetSidechainV2): void {
  if (input.length % SMARTNET_HOP !== 0) throw new Error('AEC v2 sidechain requires complete 480-sample blocks')
  for (const [name, samples] of [['aec', sidechain.aec], ['rawMic', sidechain.rawMic], ['reference', sidechain.reference]] as const) {
    if (!(samples instanceof Float32Array) || samples.length !== input.length || !samples.every(Number.isFinite)) {
      throw new Error(`AEC v2 sidechain shape/values mismatch: ${name}`)
    }
  }
  if (sidechain.evidence.length !== input.length / SMARTNET_HOP) throw new Error('AEC v2 sidechain evidence clock mismatch')
  for (let block = 0; block < sidechain.evidence.length; block++) {
    const evidence = sidechain.evidence[block]
    if (!evidence || typeof evidence.preciseReturn !== 'boolean' || typeof evidence.coldConfirmed !== 'boolean'
      || typeof evidence.returnAbsent !== 'boolean') throw new Error('AEC v2 sidechain evidence shape mismatch')
  }
}

/**
 * Offline replay of the CURRENT neural stage plus the research-only AEC v2
 * restoration policy. With no sidechain this follows the v1 replay exactly.
 * The optional sidechain is blended only after synthesis and pause rendering,
 * on the source clock exposed by the exact 304/544-sample crop.
 */
export async function renderCurrentSmartNetV2(
  input: Float32Array,
  smartnet: ort.InferenceSession,
  vad: ort.InferenceSession,
  sidechain?: ShadowSmartNetSidechainV2,
): Promise<ShadowSmartNetRenderV2> {
  if (!input.every(Number.isFinite)) throw new Error('Current SmartNet received non-finite input')
  if (sidechain) validateSidechain(input, sidechain)
  const width = hiddenSize(smartnet)
  const multires = smartnet.inputNames.includes('fine_spectrum')
  const synthesisDelaySamples = multires ? AEC_V2_MULTIRES_ALIGNMENT_SAMPLES : AEC_V2_LEGACY_ALIGNMENT_SAMPLES
  const total = Math.ceil((input.length + AEC_SHADOW_TAIL_SAMPLES) / SMARTNET_HOP) * SMARTNET_HOP
  const padded = new Float32Array(total)
  padded.set(input)
  const framer = multires ? new SmartNetMultiresStft() : new SmartNetStft()
  const guard = multires ? new SmartNetQuietProtection('protect12-bounded-v1') : null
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
  const outputNames = ['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits']

  for (let sequence = 0; sequence < blocks; sequence++) {
    const at = sequence * SMARTNET_HOP
    if (multires) (framer as SmartNetMultiresStft).analyze(padded.subarray(at, at + SMARTNET_HOP), spectrum, fine)
    else (framer as SmartNetStft).analyze(padded.subarray(at, at + SMARTNET_HOP), spectrum)
    const started = performance.now()
    const feeds: Record<string, ort.Tensor> = {
      spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
      hidden: new ort.Tensor('float32', state, [1, 1, width]),
      previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
    }
    if (multires) feeds.fine_spectrum = new ort.Tensor('float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
    const output = await smartnet.run(feeds, outputNames)
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Current SmartNet timer failed')
    inferenceTimes.push(elapsed)
    state = validated(output.hidden_out, width, 'hidden_out')
    previous = validated(output.log_magnitude_out, SMARTNET_BINS, 'log_magnitude_out')
    const enhanced = validated(output.enhanced, multires ? SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2 : SMARTNET_BINS * 2, 'enhanced')
    const logits = validated(output.auxiliary_logits, 3, 'auxiliary_logits')
    const probability = 1 / (1 + Math.exp(-logits[0]))
    if (!Number.isFinite(probability)) throw new Error('Invalid current SmartNet speech probability')
    speechProbabilities.push(probability)
    if (multires) {
      guard!.apply(fine, enhanced)
      ;(framer as SmartNetMultiresStft).synthesize(enhanced, produced)
    } else (framer as SmartNetStft).synthesize(enhanced, produced)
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

  const aligned = modelPcm.subarray(synthesisDelaySamples, synthesisDelaySamples + input.length)
  const samples = new Float32Array(input.length)
  pause.render(aligned, samples, 0, false)
  if (!samples.every(Number.isFinite)) throw new Error('Current pause gate produced non-finite audio')
  const pauseStats = pause.stats()
  if (pauseStats.failure !== null || pauseStats.vadState !== 'active') throw new Error('Current pause gate final state is unhealthy')
  if (Number(pauseStats.unknownSamples) !== 0 || Number(pauseStats.fallbackSamples) !== 0) {
    throw new Error('Current pause gate replay contains unknown/fallback samples')
  }

  let restoration: EchoRestorationStats | null = null
  if (sidechain) {
    const restore = new EchoRestorationV2(synthesisDelaySamples)
    try {
      for (let at = 0; at < input.length; at += SMARTNET_HOP) {
        const block = at / SMARTNET_HOP
        restore.process(sidechain.aec.subarray(at, at + SMARTNET_HOP),
          sidechain.rawMic.subarray(at, at + SMARTNET_HOP),
          sidechain.reference.subarray(at, at + SMARTNET_HOP),
          samples.subarray(at, at + SMARTNET_HOP), sidechain.evidence[block])
      }
      restoration = restore.stats()
    } finally {
      restore.dispose()
    }
    if (!samples.every(Number.isFinite)) throw new Error('AEC v2 restoration produced non-finite audio')
  }

  const sortedInference = inferenceTimes.slice().sort((a, b) => a - b)
  const sortedVad = vadTimes.slice().sort((a, b) => a - b)
  return {
    samples,
    inputSamples: input.length,
    renderedSamples: samples.length,
    blocks,
    synthesisDelaySamples,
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
    multires,
    restoration,
  }
}

export const AEC_SHADOW_CURRENT_RATE = SMARTNET_RATE
export const AEC_SHADOW_CURRENT_MULTIRES_DELAY = SMARTNET_SUBFRAME_DELAY
export const AEC_SHADOW_CURRENT_LEGACY_DELAY = SMARTNET_FRAME - SMARTNET_HOP
