/// <reference lib="webworker" />
// SmartNet inference runs in a dedicated Worker because onnxruntime-web cannot
// execute inside AudioWorkletGlobalScope. Audio blocks travel directly between
// this worker and the worklet over MessageChannel; React and the main thread do
// not sit in the realtime path.
import * as ort from 'onnxruntime-web/wasm'
import {
  SMARTNET_BINS,
  SMARTNET_FINE_BINS,
  SMARTNET_HOP,
  SMARTNET_SUBFRAMES,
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

let session: ort.InferenceSession | null = null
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

// Заимствование маски у соседа справа (SmartNetMaskLookahead) отключено в боевом
// тракте: на реальных клипах мыши/клавиатуры оно двигало подавление щелчка на ~0.01 дБ,
// а чистой речи стоило 0.31 дБ (19.92 против 20.23 SI-SDR) и добавляло 5 мс задержки
// (544 отсч вместо 304). Плохой обмен — синтезируем прямо выход модели. Класс и оффлайн-
// флаг --no-mask-lookahead оставлены для сравнений в smartnet-offline.mjs.
function configureGrid(active: ort.InferenceSession): void {
  if (!active.inputNames.includes('fine_spectrum')) {
    multires = null
    return
  }
  multires = new SmartNetMultiresStft()
  fineSpectrum = new Float32Array(FINE_LENGTH)
}

let busy = false
let audioPort: MessagePort | null = null
let runtimeFailed = false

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
  self.postMessage({ type: 'metrics', p50: at(0.5), p95: at(0.95), count: sorted.length })
  inferenceTimes.length = 0
}

function resetState(): void {
  hidden = new Float32Array(hiddenSize)
  previousLogMagnitude = new Float32Array(SMARTNET_BINS)
  framer.reset()
  multires?.reset()
}

function readHiddenSize(active: ort.InferenceSession): number {
  const index = active.inputNames.indexOf('hidden')
  const meta = index >= 0 ? active.inputMetadata?.[index] : undefined
  const shape = meta && 'shape' in meta ? meta.shape : undefined
  const last = shape?.[shape.length - 1]
  return typeof last === 'number' && last > 0 ? last : DEFAULT_HIDDEN_SIZE
}

function reportRuntimeFailure(reason: 'overrun' | 'inference'): void {
  if (runtimeFailed) return
  runtimeFailed = true
  audioPort?.postMessage({ type: 'runtime-failure', reason })
  self.postMessage({ type: 'runtime-failure', reason })
}

async function initialize(modelUrl: string, ortBase: string): Promise<void> {
  ort.env.wasm.wasmPaths = ortBase
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  session = await ort.InferenceSession.create(modelUrl, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
  hiddenSize = readHiddenSize(session)
  HIDDEN_DIMS = [1, 1, hiddenSize]
  configureGrid(session)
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
    const active = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    })
    session = active
    hiddenSize = readHiddenSize(active)
    HIDDEN_DIMS = [1, 1, hiddenSize]
    configureGrid(active)
    resetState()
  } finally {
    swapping = false
  }
}

async function processBlock(input: Float32Array): Promise<Float32Array | null> {
  const active = session
  if (!active || swapping || input.length !== SMARTNET_HOP) return null
  const grid = multires
  if (grid) grid.analyze(input, spectrum, fineSpectrum)
  else framer.analyze(input, spectrum)
  const feed: Record<string, ort.Tensor> = {
    spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
    hidden: new ort.Tensor('float32', hidden, HIDDEN_DIMS),
    previous_log_magnitude: new ort.Tensor('float32', previousLogMagnitude, PREVIOUS_DIMS),
  }
  if (grid) {
    feed.fine_spectrum = new ort.Tensor(
      'float32', fineSpectrum, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
  }
  const outputs = await active.run(feed)
  hidden = outputs.hidden_out.data as Float32Array<ArrayBufferLike>
  previousLogMagnitude = outputs.log_magnitude_out.data as Float32Array<ArrayBufferLike>
  const output = new Float32Array(SMARTNET_HOP)
  const enhanced = outputs.enhanced.data as Float32Array
  if (grid) {
    // Синтез прямо из выхода модели: подкадровая сетка отдаёт звук на 304 отсчёта
    // (6.33 мс) позже входа, без прежних +240 от заимствования маски.
    grid.synthesize(enhanced, output)
  } else {
    framer.synthesize(enhanced, output)
  }
  return output
}

async function handleAudioMessage(event: MessageEvent): Promise<void> {
  const data = event.data as { type?: string; samples?: Float32Array }
  if (data?.type === 'reset') {
    resetState()
    runtimeFailed = false
    return
  }
  if (data?.type !== 'block' || !data.samples || runtimeFailed) return
  if (busy) {
    reportRuntimeFailure('overrun')
    return
  }
  busy = true
  try {
    const started = performance.now()
    const output = await processBlock(data.samples)
    recordInference(performance.now() - started)
    if (output) audioPort?.postMessage({ type: 'block', samples: output }, [output.buffer])
  } catch {
    reportRuntimeFailure('inference')
  } finally {
    busy = false
  }
}

self.onmessage = async (event: MessageEvent) => {
  const data = event.data as {
    type?: string
    modelUrl?: string
    ortBase?: string
    port?: MessagePort
  }
  if (data?.type === 'init') {
    try {
      await initialize(data.modelUrl ?? '', data.ortBase ?? '')
      self.postMessage({ type: 'ready' })
    } catch (error) {
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
    }
    return
  }
  if (data?.type === 'connect' && data.port) {
    audioPort?.close()
    audioPort = data.port
    audioPort.onmessage = (message) => { void handleAudioMessage(message) }
    audioPort.start()
    self.postMessage({ type: 'channel-ready' })
    return
  }
  if (data?.type === 'reset') {
    resetState()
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
