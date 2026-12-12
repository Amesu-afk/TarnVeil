/// <reference lib="webworker" />
// SmartNet inference runs in a dedicated Worker because onnxruntime-web cannot
// execute inside AudioWorkletGlobalScope. Audio blocks travel directly between
// this worker and the worklet over MessageChannel; React and the main thread do
// not sit in the realtime path.
import * as ort from 'onnxruntime-web/wasm'
import { NativeSmartNetTransport, createNativeSmartNetSession } from './smartnetNativeRuntime'
import type { NativeSmartNetEndpoint, SmartNetRuntimeSession } from './smartnetNativeRuntime'
import { readSmartNetDiagnosticRequest } from './smartnetDiagnostics'
import type { SmartNetDiagnosticRequest, SmartNetDiagnosticTiming } from './smartnetDiagnostics'
import { SmartNetQuietProtection } from './smartnetQuietProtection'
import type { SmartNetQuietProtectionProfile } from './smartnetQuietProtection'
import {
  SMARTNET_BINS,
  SMARTNET_FRAME,
  SMARTNET_FINE_BINS,
  SMARTNET_HOP,
  SMARTNET_MAX_PENDING_HOPS,
  SMARTNET_SUBFRAMES,
  SMARTNET_SUBFRAME_DELAY,
  SmartNetMultiresStft,
  SmartNetStft,
} from './smartnetDsp'

// The recurrent width is read from the model rather than written here: a larger
// checkpoint carries a wider state, and a hardcoded size would not fail, it
// would quietly feed the network a truncated state and return plausible noise.
const DEFAULT_HIDDEN_SIZE = 256
// The recurrent state below is carried whole for the length of the call, and a
// note on why, because the obvious improvement was tried and does not work.
//
// Decaying the state looked like a large win: on continuous streams a click on
// speech scored 2.8 dB carrying the state against 7.3 dB multiplying it by 0.7
// every frame, and a click in a pause 5.9 against 15.3. It was audible anyway,
// and backwards - the harder the decay, the more clicking was heard. On clean
// speech with no click anywhere, the peak of the processing error against the
// voice ran -5.1 dB carrying the state and +0.1 dB at 0.9, all of it impulsive
// at a crest factor of 37-39 dB. Past about 0.95 the model puts spikes into
// clean speech as loud as the speech, which is what a listener calls a click.
// By RMS the same column slides mildly from -43 to -39 and predicts nothing:
// for anything judged by ear, measure the peak.
//
// The reading behind those numbers - that training on one-second windows leaves
// a warm state the model has never seen - was then tested directly and is wrong.
// Run through this worker's own conveyor on real recordings, a click with the
// state carried from the start of the stream and the same click one second after
// a reset differ by -0.03 dB, paired over 84 trials, t = -0.22, with the fresh
// state ahead in 49 % of them. There is no warm/cold gap to close, so retraining
// with carried state would be curing a disease nobody has. The decay figures
// above came from an offline path later found to disagree with this one by up to
// 28 dB, and should not be trusted on their own.
let hiddenSize = DEFAULT_HIDDEN_SIZE

// Audio reaches the model at the level it arrives at, and a note on why, because
// pre-amplifying it looked like a large free win and is not one.
//
// The model does read absolute level: its features are log1p(10 * magnitude) of a
// plain spectrum with no normalisation anywhere, and the deepest mask a click on
// speech receives is 0.504 at -45 dBFS against 0.052 at -10, so a quiet click
// leaves the mask at one and walks through. Scaling the input up and the output
// back down is exact for a constant factor, and on four real recordings it
// improved the peak left in transient blocks by 19.6, 11.5, 4.0 and 25.4 dB.
//
// None of that is audible, because the peak is a maximum over hundreds of blocks
// and one block was carrying it. Taken apart per click on the same recordings,
// +9 dB moves the median residue by 0.6 to 0.9 dB and makes the ninetieth
// percentile 3.8 to 4.0 dB *worse*, and on the one recording whose residue is
// loud enough to hear at all it raises the count of blocks left within 24 dB of
// the recording's peak from 42 to 47. Listened to blind across three families of
// material - the capture raised to a normal level, the same over speech, and
// speech with no click anywhere - it was indistinguishable from the product.
//
// The lesson outlives the gain: a maximum over transient blocks is not a measure
// of how loud the clicks are, and every headline in this area taken that way
// needs re-reading against percentiles before it is believed.
let HIDDEN_DIMS = [1, 1, hiddenSize]
const PREVIOUS_DIMS = [1, SMARTNET_BINS]

let session: SmartNetRuntimeSession | null = null
let nativeTransport: NativeSmartNetTransport | null = null
let hidden: Float32Array<ArrayBufferLike> = new Float32Array(hiddenSize)
let previousLogMagnitude: Float32Array<ArrayBufferLike> = new Float32Array(SMARTNET_BINS)
const spectrum = new Float32Array(SMARTNET_BINS * 2)
const framer = new SmartNetStft()

// Подкадровая модель отвечает не на той сетке, на которой смотрит: ей нужен второй,
// КОРОТКИЙ спектр входом, а выход она отдаёт двумя короткими кадрами вместо одного
// длинного. Ветка включается по наличию входа `fine_spectrum` в самом графе, а не по
// имени файла или сайдкару: граф - единственный источник, который не может разойтись
// с весами. Обычная модель ничего этого не создаёт и идёт прежним путём.
const FINE_LENGTH = SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2
let multires: SmartNetMultiresStft | null = null
let fineSpectrum: Float32Array = new Float32Array(0)
let quietProtection: SmartNetQuietProtection | null = null
let inputFeed: Record<string, ort.Tensor> | null = null
const AUDIO_OUTPUT_NAMES = ['enhanced', 'hidden_out', 'log_magnitude_out']
let pauseSuppression = false
let speechProbability = NaN
let transientProbability = NaN
let interfererProbability = NaN

// Заимствование маски у соседа справа (SmartNetMaskLookahead) отключено в боевом
// тракте: на реальных клипах мыши/клавиатуры оно двигало подавление щелчка на ~0.01 дБ,
// а чистой речи стоило 0.31 дБ (19.92 против 20.23 SI-SDR) и добавляло 5 мс задержки
// (544 отсч вместо 304). Плохой обмен — синтезируем прямо выход модели. Класс и оффлайн-
// флаг --no-mask-lookahead оставлены для сравнений в smartnet-offline.mjs.
function configureGrid(active: SmartNetRuntimeSession): void {
  if (!active.inputNames.includes('fine_spectrum')) {
    multires = null
    return
  }
  multires = new SmartNetMultiresStft()
  fineSpectrum = new Float32Array(FINE_LENGTH)
}

let busy = false
let stateGeneration = 0
let audioPort: MessagePort | null = null
let runtimeFailed = false
// Use the same bounded spike budget as the Worklet: one in-flight hop and
// the remaining waiting hops. A stricter queue disabled the model after a
// brief delivery burst even when its normal inference met the 10 ms budget.
const MAX_QUEUED_BLOCKS = SMARTNET_MAX_PENDING_HOPS - 1
interface AudioBlock { samples: Float32Array; sequence: number; generation: number; receivedMs?: number }
const audioQueue: AudioBlock[] = []
let streamGeneration = 0
let nextSequence = 0

interface DiagnosticCapture extends SmartNetDiagnosticRequest {
  frames: SmartNetDiagnosticTiming[]
  inputs: Float32Array[]
  outputs: Float32Array[]
}
let diagnostic: DiagnosticCapture | null = null

function finishDiagnostic(id: string): void {
  const capture = diagnostic
  if (!capture || capture.id !== id) return
  diagnostic = null
  const inputs = new Float32Array(capture.frames.length * SMARTNET_HOP)
  const outputs = new Float32Array(inputs.length)
  for (let i = 0; i < capture.frames.length; i++) {
    inputs.set(capture.inputs[i], i * SMARTNET_HOP)
    outputs.set(capture.outputs[i], i * SMARTNET_HOP)
  }
  self.postMessage({ type: 'diagnostic-result', id, hiddenSize, timeOriginMs: performance.timeOrigin,
    frames: capture.frames, inputs, outputs },
    [inputs.buffer, outputs.buffer])
}

// Диагностика стоимости: время обработки блока (инференс + DSP) при бюджете кадра 10 мс.
// Раз в окно шлём наверх p50/p95 — так видно, подбирается ли слабая машина к потолку,
// за которым начинается overrun и аварийный проход.
const INFERENCE_WINDOW = 300
const inferenceTimes: number[] = []
function recordInference(ms: number): void {
  inferenceTimes.push(ms)
  if (inferenceTimes.length < INFERENCE_WINDOW) return
  const sorted = inferenceTimes.slice().sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
  self.postMessage({ type: 'metrics', p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted[sorted.length - 1], count: sorted.length })
  inferenceTimes.length = 0
}

// Graceful degradation под sustained-нагрузкой (OBS x264 + игра на тех же
// ядрах): измерено — под AVX-нагрузкой инференс на хоп превышает бюджет
// 10 мс даже на i9 (медиана 11 мс), и очередь умирает overrun'ом в фолбэк.
// Вместо падения обрабатываем через хоп, переиспользуя маску прошлого
// реального кадра (маска выводится делением enhanced/mixture). Децимация
// включается/выключается по EMA времени блока с гистерезисом — шумоподавление
// деградирует мягко, а не обрывается.
let maskReuse: Float32Array | null = null
let decimate = false
let decimatePhase = false
let inferenceEmaMs = 0
const DECIMATE_ON_MS = 9.5
const DECIMATE_OFF_MS = 6.5
const reuseEnhanced = new Float32Array(FINE_LENGTH)

function deriveMask(enhanced: Float32Array, mixture: Float32Array): Float32Array {
  const mask = new Float32Array(enhanced.length)
  for (let i = 0; i < enhanced.length; i += 2) {
    const er = enhanced[i], ei = enhanced[i + 1]
    const mr = mixture[i], mi = mixture[i + 1]
    const denom = mr * mr + mi * mi
    if (denom < 1e-12) continue
    mask[i] = Math.max(-2, Math.min(2, (er * mr + ei * mi) / denom))
    mask[i + 1] = Math.max(-2, Math.min(2, (ei * mr - er * mi) / denom))
  }
  return mask
}

function applyMaskReuse(mixture: Float32Array, mask: Float32Array): Float32Array {
  for (let i = 0; i < mixture.length; i += 2) {
    const mr = mixture[i], mi = mixture[i + 1]
    reuseEnhanced[i] = mr * mask[i] - mi * mask[i + 1]
    reuseEnhanced[i + 1] = mr * mask[i + 1] + mi * mask[i]
  }
  return reuseEnhanced
}

function resetState(): void {
  quietProtection?.reset()
  stateGeneration++
  audioQueue.length = 0
  hidden = new Float32Array(hiddenSize)
  previousLogMagnitude = new Float32Array(SMARTNET_BINS)
  speechProbability = transientProbability = interfererProbability = NaN
  framer.reset()
  multires?.reset()
  // The fixed spectrum buffers and recurrent inputs can keep their Tensor
  // descriptors for this generation. Avoid allocating four feeds per 10 ms hop.
  inputFeed = {
    spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
    hidden: new ort.Tensor('float32', hidden, HIDDEN_DIMS),
    previous_log_magnitude: new ort.Tensor('float32', previousLogMagnitude, PREVIOUS_DIMS),
  }
  if (multires) inputFeed.fine_spectrum = new ort.Tensor(
    'float32', fineSpectrum, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
  inferenceTimes.length = 0
  maskReuse = null
  decimate = false
  decimatePhase = false
  inferenceEmaMs = 0
}

function readHiddenSize(active: SmartNetRuntimeSession): number {
  const index = active.inputNames.indexOf('hidden')
  const meta = index >= 0 ? active.inputMetadata?.[index] : undefined
  const shape = meta && 'shape' in meta ? meta.shape : undefined
  const last = shape?.[shape.length - 1]
  return typeof last === 'number' && last > 0 ? last : DEFAULT_HIDDEN_SIZE
}

function reportRuntimeFailure(reason: 'overrun' | 'inference'): void {
  if (runtimeFailed) return
  runtimeFailed = true
  stateGeneration++
  audioQueue.length = 0
  audioPort?.postMessage({ type: 'runtime-failure', reason, generation: streamGeneration })
  self.postMessage({ type: 'runtime-failure', reason })
}

async function createRuntimeSession(modelUrl: string): Promise<SmartNetRuntimeSession> {
  if (nativeTransport) {
    try {
      const native = await createNativeSmartNetSession(nativeTransport, modelUrl)
      if (native) return native
    } catch { self.postMessage({ type: 'native-unavailable' }) }
  }
  return ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
}

async function initialize(modelUrl: string, ortBase: string, endpoint?: NativeSmartNetEndpoint): Promise<void> {
  ort.env.wasm.wasmPaths = ortBase
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  if (endpoint) { try { nativeTransport = new NativeSmartNetTransport(endpoint) } catch { nativeTransport = null } }
  session = await createRuntimeSession(modelUrl)
  hiddenSize = readHiddenSize(session)
  HIDDEN_DIMS = [1, 1, hiddenSize]
  configureGrid(session)
  resetState()
  // Pay first-use WASM/DSP initialization before audio hops are connected.
  // Reset afterwards: these silent probes must not become the call's history.
  const silence = new Float32Array(SMARTNET_HOP)
  for (let i = 0; i < 5; i++) await processBlock(silence)
  resetState()
}

// Development only: a listening test compares checkpoints, and auditory memory
// is far too short to compare them across a page reload. Swapping the session in
// place costs a fraction of a second of audio and lets two models be told apart
// while talking. Production never sends the message that triggers it.
let swapping = false

async function loadModel(modelUrl: string): Promise<void> {
  swapping = true
  try {
    const active = await createRuntimeSession(modelUrl)
    const previous = session
    session = active
    hiddenSize = readHiddenSize(active)
    HIDDEN_DIMS = [1, 1, hiddenSize]
    configureGrid(active)
    resetState()
    void previous?.release?.().catch(() => {})
  } finally {
    swapping = false
  }
}

async function processBlock(
  input: Float32Array,
  timing?: SmartNetDiagnosticTiming,
  reuseMask = false,
): Promise<Float32Array | null> {
  const active = session
  const feed = inputFeed
  if (!active || !feed || swapping || input.length !== SMARTNET_HOP) return null
  const generation = stateGeneration
  const grid = multires
  if (grid) grid.analyze(input, spectrum, fineSpectrum)
  else framer.analyze(input, spectrum)
  if (import.meta.env.DEV && timing) timing.analyzeMs = performance.now() - timing.startedMs
  let enhanced: Float32Array
  let nextHidden: Float32Array | null = null
  let nextMagnitude: Float32Array | null = null
  let inferenceFinished = import.meta.env.DEV && timing ? performance.now() : 0
  if (reuseMask && maskReuse) {
    // Децимация под нагрузкой: маска прошлого реального кадра на текущий
    // спектр. Состояние GRU и aux-вероятности остаются от прошлого кадра.
    enhanced = applyMaskReuse(grid ? fineSpectrum : spectrum, maskReuse)
  } else {
    const inferenceStarted = import.meta.env.DEV && timing ? performance.now() : 0
    const outputs = await active.run(feed, pauseSuppression ? [...AUDIO_OUTPUT_NAMES, 'auxiliary_logits'] : AUDIO_OUTPUT_NAMES)
    inferenceFinished = import.meta.env.DEV && timing ? performance.now() : 0
    if (import.meta.env.DEV && timing) timing.inferenceMs = inferenceFinished - inferenceStarted
    // Reset/model replacement can arrive while ORT is awaiting completion. An
    // old frame must neither restore old recurrent state nor reach the new call.
    if (generation !== stateGeneration || active !== session) return null
    // Do not preserve poisoned recurrent state or send NaN into the audio graph.
    // A completed inference is not necessarily a valid model result.
    nextHidden = validatedOutput(outputs.hidden_out, hiddenSize)
    nextMagnitude = validatedOutput(outputs.log_magnitude_out, SMARTNET_BINS)
    enhanced = validatedOutput(outputs.enhanced, grid ? FINE_LENGTH : SMARTNET_BINS * 2)
    maskReuse = deriveMask(enhanced, grid ? fineSpectrum : spectrum)
    if (pauseSuppression) {
      const logits = outputs.auxiliary_logits?.data
      const probability = (index: number) => logits instanceof Float32Array && logits.length === 3 && Number.isFinite(logits[index])
        ? 1 / (1 + Math.exp(-logits[index])) : NaN
      speechProbability = probability(0)
      transientProbability = probability(1)
      interfererProbability = probability(2)
    } else {
      speechProbability = transientProbability = interfererProbability = NaN
    }
  }
  // This transferred hop is owned exclusively by the Worker. Analysis has
  // already copied it into the STFT history, so return its buffer as the audio
  // result instead of allocating another 480-sample array every 10 ms.
  const output = input
  if (grid) {
    // Синтез прямо из выхода модели: подкадровая сетка отдаёт звук на 304 отсчёта
    // (6.33 мс) позже входа, без прежних +240 от заимствования маски.
    quietProtection?.apply(fineSpectrum, enhanced)
    grid.synthesize(enhanced, output)
  } else {
    framer.synthesize(enhanced, output)
  }
  if (!output.every(Number.isFinite)) throw new Error('Invalid SmartNet audio output')
  if (nextHidden) hidden.set(nextHidden)
  if (nextMagnitude) previousLogMagnitude.set(nextMagnitude)
  if (import.meta.env.DEV && timing) {
    timing.postprocessMs = performance.now() - inferenceFinished
    timing.hiddenTailAfter = hidden[hidden.length - 1]
    if (pauseSuppression) {
      timing.speechProbability = speechProbability
      timing.transientProbability = transientProbability
      timing.interfererProbability = interfererProbability
    }
  }
  return output
}

function validatedOutput(tensor: ort.Tensor | undefined, length: number): Float32Array<ArrayBufferLike> {
  const data = tensor?.data
  if (!(data instanceof Float32Array) || data.length !== length || !data.every(Number.isFinite)) {
    throw new Error('Invalid SmartNet model output')
  }
  return data
}

async function handleAudioMessage(event: MessageEvent, receivingPort: MessagePort): Promise<void> {
  if (receivingPort !== audioPort) return
  const data = event.data as { type?: string; samples?: Float32Array; sequence?: number; generation?: number }
  if (data?.type === 'reset') {
    if (!Number.isSafeInteger(data.generation) || data.generation! < streamGeneration) return
    resetState()
    streamGeneration = data.generation!
    nextSequence = 0
    runtimeFailed = false
    return
  }
  if (data?.type !== 'block' || !data.samples || runtimeFailed) return
  if (data.generation !== streamGeneration) return
  if (!(data.samples instanceof Float32Array) || data.samples.length !== SMARTNET_HOP || !data.samples.every(Number.isFinite)
    || !Number.isSafeInteger(data.sequence) || data.sequence !== nextSequence) {
    reportRuntimeFailure('inference')
    return
  }
  if (audioQueue.length >= MAX_QUEUED_BLOCKS) {
    reportRuntimeFailure('overrun')
    return
  }
  nextSequence++
  audioQueue.push({ samples: data.samples, sequence: data.sequence!, generation: data.generation!,
    ...(import.meta.env.DEV && diagnostic ? { receivedMs: performance.now() } : {}) })
  if (busy) return
  busy = true
  try {
    while (audioQueue.length && !runtimeFailed) {
      const block = audioQueue.shift()!
      const generation = stateGeneration
      const port: MessagePort | null = audioPort
      const startSample = block.sequence * SMARTNET_HOP - (multires ? SMARTNET_SUBFRAME_DELAY : SMARTNET_FRAME - SMARTNET_HOP)
      try {
        const started = performance.now()
        const capture = import.meta.env.DEV && diagnostic && diagnostic.frames.length < diagnostic.maxBlocks ? diagnostic : null
        const timing: SmartNetDiagnosticTiming | undefined = capture ? {
          sequence: block.sequence, generation: block.generation, startSample,
          receivedMs: block.receivedMs ?? started, startedMs: started,
          analyzeMs: 0, inferenceMs: 0, postprocessMs: 0, totalMs: 0,
          hiddenTailBefore: hidden[hidden.length - 1], hiddenTailAfter: 0,
        } : undefined
        const capturedInput = capture ? block.samples.slice() : null
        const reuse = decimate && decimatePhase && maskReuse !== null
        decimatePhase = decimate ? !decimatePhase : false
        const output = await processBlock(block.samples, timing, reuse)
        if (generation !== stateGeneration || port !== audioPort || runtimeFailed) continue
        if (!reuse) {
          const blockMs = performance.now() - started
          recordInference(blockMs)
          inferenceEmaMs = inferenceEmaMs === 0 ? blockMs : inferenceEmaMs * 0.92 + blockMs * 0.08
          if (!decimate && inferenceEmaMs > DECIMATE_ON_MS) decimate = true
          else if (decimate && inferenceEmaMs < DECIMATE_OFF_MS) decimate = false
        }
        if (import.meta.env.DEV && output && timing && capture && capture === diagnostic) {
          timing.totalMs = performance.now() - started
          capture.frames.push(timing)
          // Buffer reuse must not replace a diagnostic input with its output.
          capture.inputs.push(capturedInput!)
          capture.outputs.push(output.slice())
        }
        if (output) port?.postMessage({ type: 'block', samples: output, sequence: block.sequence,
          generation: block.generation, startSample,
          ...(pauseSuppression ? { speechProbability } : {}) }, [output.buffer])
      } catch {
        if (generation === stateGeneration) reportRuntimeFailure('inference')
      }
    }
  } finally {
    busy = false
  }
}

self.onmessage = async (event: MessageEvent) => {
  const data = event.data as {
    type?: string
    modelUrl?: string
    quietProtection?: SmartNetQuietProtectionProfile
    pauseSuppression?: boolean
    ortBase?: string
    port?: MessagePort
    native?: NativeSmartNetEndpoint
    id?: string
    maxBlocks?: number
  }
  if (import.meta.env.DEV && data?.type === 'diagnostic-start') {
    const request = readSmartNetDiagnosticRequest(data)
    if (request && !diagnostic) {
      diagnostic = { ...request, frames: [], inputs: [], outputs: [] }
      self.postMessage({ type: 'diagnostic-ready', id: request.id })
    }
    return
  }
  if (import.meta.env.DEV && data?.type === 'diagnostic-stop' && data.id) {
    finishDiagnostic(data.id)
    return
  }
  if (data?.type === 'init') {
    try {
      pauseSuppression = data.pauseSuppression === true
      quietProtection = data.quietProtection === 'protect12-v1' || data.quietProtection === 'protect12-bounded-v1' ? new SmartNetQuietProtection(data.quietProtection) : null
      await initialize(data.modelUrl ?? '', data.ortBase ?? '', data.native)
      self.postMessage({ type: 'ready', runtime: session?.runtimeKind ?? 'wasm' })
    } catch (error) {
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
    }
    return
  }
  if (data?.type === 'connect' && data.port) {
    audioPort?.close()
    pauseSuppression = data.pauseSuppression === true
    quietProtection = data.quietProtection === 'protect12-v1' || data.quietProtection === 'protect12-bounded-v1' ? new SmartNetQuietProtection(data.quietProtection) : null
    resetState()
    streamGeneration = 0
    nextSequence = 0
    runtimeFailed = false
    audioPort = data.port
    const port = audioPort
    port.onmessage = (message) => { void handleAudioMessage(message, port) }
    audioPort.start()
    self.postMessage({ type: 'channel-ready' })
    return
  }
  if (data?.type === 'disconnect') {
    const port = audioPort
    audioPort = null
    if (port) {
      port.onmessage = null
      port.close()
    }
    resetState()
    streamGeneration = 0
    nextSequence = 0
    runtimeFailed = false
    self.postMessage({ type: 'disconnected' })
    return
  }
  if (data?.type === 'reset') {
    resetState()
    streamGeneration = 0
    nextSequence = 0
    runtimeFailed = false
    return
  }
  if (data?.type === 'load-model' && data.modelUrl) {
    try {
      await loadModel(data.modelUrl)
      runtimeFailed = false
      self.postMessage({ type: 'model-loaded', modelUrl: data.modelUrl })
    } catch (error) {
      self.postMessage({
        type: 'model-error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

export {}
