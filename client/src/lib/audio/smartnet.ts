import workletUrl from './smartnetWorklet.ts?worker&url'
import { appOrigin } from '../net/api'
import { SMARTNET_RATE } from './smartnetDsp'
import { waitForWorkletReady, workletBlobUrl } from './workletLoader'
import { createNativeSmartNetBridge } from './smartnetNativeBridge'
import type { NativeSmartNetBridge } from './smartnetNativeBridge'
import type { SmartNetQuietProtectionProfile } from './smartnetQuietProtection'
import type { AudioProcessingOptions } from './audioTuning'
import { connectSmartNetPauseWorker, type SmartNetPauseState } from './smartnetPauseRuntime'

const NODE_NAME = 'tarnveil-smartnet'
// Which checkpoint the Smart mode («Умное») runs. stage3 was trained and scored on scenes whose
// median ratio was -5.4 dB - the noise louder than the speaker - a regime a call
// never reaches; measured at a realistic ratio it made noise under speech worse
// by 2.2 dB. This one is trained on realistic ratios with the transient peaks
// left alone, on 25 hours of clean speech rather than 1.6, and at 8.5M
// parameters rather than 1.5M - the width was what mattered. Measured on real
// recordings against the shipped stage3: keyboard clicks 1.8 -> 6.8 dB, breath
// 0.2 -> 11.8 dB, past DeepFilterNet 3's 9.3 while leaving the voice alone
// (0.00 dB against its -1.18). The same corpus at the old width scored 2.8 and
// 0.1: capacity, not data, was the ceiling. Mouse clicks measure 6.6 dB on
// clips it never trained on - the corpus gained a real mouse class here, where
// before it held one recording.
//
// Every transient in the corpus had been recorded a hand's width from a
// microphone, so a click from across the room was a sound the model had never
// met - reported as a mouse that is suppressed up close and audible further
// away. Convolving the transient tracks with 72 measured room responses, one
// to fifteen feet, moved keyboard clicks 6.8 -> 8.8 dB and breath 11.8 -> 13.0.
//
// Mining the corpus for what the previous model kept failing on found no weak
// ingredient: every category of click scored within 2.8 dB of every other, flat
// against level and against how far the speaker sat above the noise. What it
// found instead was a tail - about one scene in ten where the model does
// nothing at all - spread evenly through all of them, which says the difficulty
// is in how a click happens to land on a phoneme rather than in any sound the
// corpus is short of. Weighting those examples as they arrive, by the model's
// own error on the frames where a click sits on top of speech, moved the
// keyboard under speech 2.6 -> 3.3 dB, in pauses 7.9 -> 8.9, breath 13.0 ->
// 13.3, and lifted the worst tenth of scenes 0.59 -> 0.77, without costing the
// voice (+0.04 -> +0.01 dB).
//
// The control matters more than the numbers: the same 24k steps from the same
// parent with the corpus and loss untouched made the real recordings clearly
// worse - keyboard 2.6 -> 0.9, breath 13.0 -> 9.9 - while still improving on
// the generator's own scenes. Training longer overfits the scene generator, and
// the generator's metric cannot see it happening. Judge on the recordings.
//
// Raising the share of room-convolved transients from 45 to 70 % was the other
// half of this run and it failed at what it was for: a keyboard heard across a
// room still scores 1.5 dB under the same keyboard up close, exactly as before.
// Distance is not a shortage of examples, and why it costs what it does is not
// yet known.
//
// Cost, measured on the wasm build the worker runs rather than guessed from
// native timings: 3.9 ms per frame, 4.5 ms at the 95th, against a 10 ms hop -
// unchanged, the architecture is the same. Comfortable on a desktop; a phone is
// a different machine and this has not been measured there. The narrower x2
// (4.3M, 2.2 ms, half the file) is kept beside it in smartnet-assets, as are
// the older models.
//
// 2026-08-20: replaced by v33, which is v7 fine-tuned for 24k steps with the 1232
// curated room responses wired in instead of 72. On a 2112-scenario grid over 42
// mouse devices it suppresses the click peak by 2.90 dB more than v7 on devices it
// has never seen, winning 68.8 % of scenarios, and the owner heard the difference -
// the first candidate of the whole effort that did not "sound like production".
//
// It is not free. On speech with no click present it costs 1.04 dB of fidelity, in
// 100 % of scenarios. What made that acceptable is where the cost sits: peak damage
// is identical to v7 (16.9 vs 16.9 dB under the speech peak, and so on across the
// test utterances), so v33 adds no new artefact, only slightly more of the same one.
// Two other data additions were tried in the same run and rejected: 28.5 h of CC0
// noise did nothing, and doubling the mouse corpus to 416 devices moved click
// suppression by -0.05 dB.
//
// Cost is unchanged because the architecture is: same 8.5M parameters, same 34.2 MB
// file, and 1.68 ms per frame against v7's 1.63 measured natively. The 3.9/4.5 ms
// wasm figures above carry over by that identity and were NOT re-measured on wasm.
// 2026-08-24: заменена на v54 — та же архитектура плюс подкадровая голова, обученная
// с фазочувствительной целью (`phase_sensitive_target`). По восьми источникам щелчков,
// боевым трактом с ClickSuppressorV2, медианы:
//
//                     поверх речи   невиденные   в паузе   SI-SDR чистой речи
//   v33 (прежняя)             4.5          4.0      41.2                 18.2
//   v54 + взгляд вперёд       6.2          5.1      42.8                 17.7
//
// Побед над v33 поверх речи — восемь из восьми, включая устройства, которых модель не
// видела. И худшая десятая нажатий перестала быть отрицательной (−0.3 → +0.4): прежняя
// в худших 10 % случаев делала щелчок ГРОМЧЕ, чем он был на входе.
//
// Платится 0.5 дБ верности на чистой речи. Ровно на этом месте предыдущий кандидат
// (v48, те же щелчки, но 16.2) был ОТКЛОНЁН ухом владельца; v54 на тех же дорожках
// принят: «лучше убирает звуки мышки и клавы и не так сильно режет речь».
// Дорожки — smartnet/listening/2026-08-24-v54/.
//
// Стоимость счёта не выросла: 1.84 мс на кадр против 1.82 у v33 (p50, 800 кадров,
// нативный onnxruntime) при бюджете кадра 10 мс, файл те же 34.2 МБ. Ожидание, что
// вторая STFT и удвоенный синтез съедят бюджет, не подтвердилось — декодер подкадровой
// модели кончается на 257 полосах вместо транспонированной свёртки до 513.
//
// Сейчас Worker использует v54 без заимствования маски: задержка синтеза — 304
// отсчёта (6.33 мс). Исторический вариант с lookahead из таблицы выше добавлял
// ещё 240 отсчётов, возвращая задержку к 544 отсчётам (11.33 мс).
//
// v33 лежит рядом в smartnet-assets и доступна через setSmartNetModel для сравнения.
// Accepted repair1600 + frozen generic pause protection. Versioned separately
// from v54: immutable browser caches must never alias different model weights.
export const SMARTNET_MODEL = 'smartnet-v54-clicks-v1'
const READY_TIMEOUT_MS = 20_000
const CHANNEL_TIMEOUT_MS = 5_000
const IDLE_WORKER_TTL_MS = 60_000
const registered = new WeakSet<BaseAudioContext>()

let idleWorker: Worker | null = null
const nativeBridges = new WeakMap<Worker, NativeSmartNetBridge>()
const workerRuntimes = new WeakMap<Worker, SmartNetStats['runtime']>()
function terminateWorker(worker: Worker): void {
  nativeBridges.get(worker)?.dispose()
  nativeBridges.delete(worker)
  workerRuntimes.delete(worker)
  worker.terminate()
}
let idleWorkerTimer: ReturnType<typeof setTimeout> | null = null

// Live checkpoint switching for listening tests, development only. Three times
// this week a change that measured well turned out to be audible in a way the
// measurement did not show, so which model ships is decided by ear - and by ear
// means switching between them while talking, not across a page reload.
const liveWorkers = new Set<Worker>()
let requestedModel: string | null = null
type ModelListener = (name: string, state: 'loading' | 'ready' | 'failed') => void
const modelListeners = new Set<ModelListener>()

function announceModel(name: string, state: 'loading' | 'ready' | 'failed'): void {
  for (const listener of modelListeners) listener(name, state)
}

function sendModel(worker: Worker, name: string): void {
  worker.postMessage({ type: 'load-model', modelUrl: `${runtimeOrigin()}/smartnet/${name}.onnx` })
}

export function setSmartNetModel(name: string): void {
  requestedModel = name
  announceModel(name, 'loading')
  for (const worker of liveWorkers) sendModel(worker, name)
  if (liveWorkers.size === 0) announceModel(name, 'ready')
}

function trackWorker(worker: Worker): void {
  if (!import.meta.env.DEV) return
  liveWorkers.add(worker)
  // A worker from the idle pool still holds whatever checkpoint it was last
  // given, so the current choice is re-sent even when that choice is the default
  // one - otherwise picking the default in the panel leaves a parked worker on
  // the previous checkpoint while the panel says otherwise, and a listening test
  // quietly compares the wrong pair. Sent to this worker alone: the others are
  // already on it, and announcing again would blink the whole panel.
  if (requestedModel) sendModel(worker, requestedModel)
}

function untrackWorker(worker: Worker): void {
  if (!import.meta.env.DEV) return
  liveWorkers.delete(worker)
  if (liveWorkers.size > 0) return
  modelListeners.clear()
}

function dropIdleWorker(): void {
  if (idleWorkerTimer) clearTimeout(idleWorkerTimer)
  idleWorkerTimer = null
  if (idleWorker) terminateWorker(idleWorker)
  idleWorker = null
}

function parkWorker(worker: Worker): void {
  if (idleWorker) {
    terminateWorker(worker)
    return
  }
  // A disconnected node can still have hops and inference results in flight.
  // Drain the old channel before exposing this Worker to the next microphone:
  // otherwise an old runtime-failure can reach the new node's listener.
  const timeout = setTimeout(() => {
    worker.onmessage = null
    terminateWorker(worker)
  }, CHANNEL_TIMEOUT_MS)
  worker.onmessage = (event: MessageEvent) => {
    if (event.data?.type !== 'disconnected') return
    clearTimeout(timeout)
    worker.onmessage = null
    if (idleWorker) terminateWorker(worker)
    else {
      idleWorker = worker
      idleWorkerTimer = setTimeout(dropIdleWorker, IDLE_WORKER_TTL_MS)
    }
  }
  worker.postMessage({ type: 'disconnect' })
}

function takeIdleWorker(): Worker | null {
  const worker = idleWorker
  if (!worker) return null
  idleWorker = null
  if (idleWorkerTimer) clearTimeout(idleWorkerTimer)
  idleWorkerTimer = null
  worker.postMessage({ type: 'reset' })
  return worker
}

function runtimeOrigin(): string {
  // Electron/Tauri development still renders from Vite. Use that origin so a
  // locally trained model can be tested without publishing it first.
  return import.meta.env.DEV ? window.location.origin : appOrigin()
}

// Диагностика реального времени: счётчики воркета (опоздания буфера, текущая глубина
// очереди) и стоимость воркера (p50/p95 обработки блока при бюджете 10 мс). Поля
// приходят порциями из двух потоков и накапливаются, поэтому все опциональны.
export interface SmartNetStats {
  model?: string
  pauseSuppression?: SmartNetPauseState
  vad?: SmartNetPauseState
  pauseGate?: { unknownSamples?: number; attenuatedSamples?: number; failure?: string | null; vadState?: string; vadFailure?: string | null }
  runtime?: 'wasm' | 'native-cpu'
  underruns?: number
  queueBlocks?: number
  inferenceP50?: number
  inferenceP95?: number
  inferenceP99?: number
  inferenceMax?: number
  lateBlocks?: number
  playbackDelaySamples?: number
  processedSamples?: number
  underrunSamples?: number
  bypassSamples?: number
  sourceOriginFrame?: number
}

export interface SmartNetNode {
  node: AudioWorkletNode
  onFailure(listener: (reason: SmartNetRuntimeFailureReason) => void): () => void
  onStats(listener: (stats: SmartNetStats) => void): () => void
  bypass(): boolean
  playbackDelaySamples(): number
  dispose(): void
}

export type SmartNetRuntimeFailureReason =
  | 'overrun'
  | 'inference'
  | 'startup-timeout'
  | 'unknown'

function runtimeFailureReason(value: unknown): SmartNetRuntimeFailureReason {
  return value === 'overrun' || value === 'inference' || value === 'startup-timeout'
    ? value
    : 'unknown'
}

export interface SmartNetOptions {
  // Product microphone paths use smartNetOptionsForAudioProcessing. Low-level
  // callers can still omit the profile for diagnostic comparisons with v54.
  quietProtection?: SmartNetQuietProtectionProfile
  pauseSuppression?: boolean
  // Opt-in deeper pause floor. Omitted = the historical 18 dB profile.
  pauseFloorDb?: number
  pauseLowShelfDb?: number
  pauseLowShelfHz?: number
  pauseAfterFrames?: number
}

// QA flag for the conservative deep-pause profile. Off in normal builds; a dev
// console can set globalThis.__TARNVEIL_PAUSE_GATE_DEEP__ = true, and a build
// can set VITE_PAUSE_GATE_DEEP=1 for an A/B. The opt-in stays at 24 dB without
// the extra low shelf; the more aggressive 30 dB + shelf remains available only
// through explicit low-level options. The default product profile stays 18 dB.
export function pauseGateDeepRequested(): boolean {
  const fromBuild = typeof import.meta !== 'undefined'
    && (import.meta as { env?: Record<string, unknown> }).env?.VITE_PAUSE_GATE_DEEP === '1'
  const fromRuntime = (globalThis as { __TARNVEIL_PAUSE_GATE_DEEP__?: unknown })
    .__TARNVEIL_PAUSE_GATE_DEEP__ === true
  return fromBuild || fromRuntime
}

export function smartNetOptionsForAudioProcessing(
  processing: Pick<AudioProcessingOptions, 'noiseSuppression'>,
): SmartNetOptions {
  if (processing.noiseSuppression !== 'smartnet') return {}
  // Quiet-speech protection is part of regular Smart mode, including old settings.
  const options: SmartNetOptions = { quietProtection: 'protect12-bounded-v1', pauseSuppression: true }
  if (pauseGateDeepRequested()) {
    options.pauseFloorDb = 24
    options.pauseLowShelfDb = 0
    options.pauseLowShelfHz = 500
    options.pauseAfterFrames = 6
  }
  return options
}

export async function createSmartNetNode(ctx: BaseAudioContext, options: SmartNetOptions = {}): Promise<SmartNetNode | null> {
  if (ctx.sampleRate !== SMARTNET_RATE || typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) {
    return null
  }
  const quietProtection = options.quietProtection === 'protect12-v1' || options.quietProtection === 'protect12-bounded-v1' ? options.quietProtection : undefined
  let worker: Worker | null = null
  let initialRuntime: SmartNetStats['runtime']
  try {
    if (!registered.has(ctx)) {
      await ctx.audioWorklet.addModule(await workletBlobUrl(workletUrl))
      registered.add(ctx)
    }
    const node = new AudioWorkletNode(ctx, NODE_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      ...(options.pauseSuppression ? { processorOptions: {
        pauseSuppression: true,
        ...(options.pauseFloorDb !== undefined ? { pauseFloorDb: options.pauseFloorDb } : {}),
        ...(options.pauseLowShelfDb !== undefined ? { pauseLowShelfDb: options.pauseLowShelfDb } : {}),
        ...(options.pauseLowShelfHz !== undefined ? { pauseLowShelfHz: options.pauseLowShelfHz } : {}),
        ...(options.pauseAfterFrames !== undefined ? { pauseAfterFrames: options.pauseAfterFrames } : {}),
      } } : {}),
    })
    if (!await waitForWorkletReady(node, 5_000)) {
      node.disconnect()
      return null
    }

    worker = takeIdleWorker()
    if (worker) initialRuntime = workerRuntimes.get(worker)
    if (!worker) {
      worker = new Worker(new URL('./smartnetWorker.ts', import.meta.url), { type: 'module' })
      const native = await createNativeSmartNetBridge()
      if (native) nativeBridges.set(worker, native)
      const modelReady = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS)
        worker!.onmessage = (event: MessageEvent) => {
          const data = event.data as { type?: string; runtime?: SmartNetStats['runtime'] }
          if (data?.type === 'ready') {
            initialRuntime = data.runtime
            workerRuntimes.set(worker!, data.runtime)
            clearTimeout(timer)
            resolve(true)
          } else if (data?.type === 'error') {
            clearTimeout(timer)
            resolve(false)
          }
        }
      })
      const origin = runtimeOrigin()
      worker.postMessage({
        type: 'init',
        modelUrl: `${origin}/smartnet/${SMARTNET_MODEL}.onnx`,
        ortBase: `${origin}/gtcrn/ort/`,
        quietProtection,
        pauseSuppression: options.pauseSuppression === true,
        native: native?.endpoint,
      }, native?.endpoint.transport === 'port' ? [native.endpoint.port] : [])
      if (!await modelReady) {
        terminateWorker(worker)
        node.disconnect()
        return null
      }
    }

    const activeWorker = worker
    trackWorker(activeWorker)
    const failureListeners = new Set<(reason: SmartNetRuntimeFailureReason) => void>()
    let runtimeFailed = false
    let failureReason: SmartNetRuntimeFailureReason = 'unknown'
    let disposed = false
    let lastFrameAt = performance.now()
    let lastWatchAt = lastFrameAt
    let lastWatchAudioTime = ctx.currentTime
    let watchTimer: ReturnType<typeof setInterval> | null = null
    const stopWatch = () => {
      if (watchTimer !== null) clearInterval(watchTimer)
      watchTimer = null
    }
    let rendererStopped = false
    const notifyFailure = (reason: unknown, stopped = false) => {
      const wasStopped = rendererStopped
      if (stopped) rendererStopped = true
      if (disposed || (runtimeFailed && (!stopped || wasStopped))) return
      runtimeFailed = true
      if (stopped) stopWatch()
      else node.port.postMessage({ type: 'BYPASS', reason: runtimeFailureReason(reason) })
      failureReason = runtimeFailureReason(reason)
      for (const listener of failureListeners) listener(failureReason)
    }
    const watch = () => {
      if (watchTimer !== null || runtimeFailed || disposed) return
      lastFrameAt = performance.now()
      lastWatchAt = lastFrameAt
      lastWatchAudioTime = ctx.currentTime
      watchTimer = setInterval(() => {
        const now = performance.now()
        const audioTime = ctx.currentTime
        // Device/host audio can stop advancing while state remains "running".
        // A heartbeat cannot render in that interval; neither that nor a
        // suspended context or throttled main thread proves DSP failure.
        if (ctx.state !== 'running' || now - lastWatchAt > 1_000 || audioTime <= lastWatchAudioTime) lastFrameAt = now
        else if (now - lastFrameAt > 1_500) notifyFailure('inference', true)
        lastWatchAt = now
        lastWatchAudioTime = audioTime
      }, 500)
    }
    const onProcessorError = () => notifyFailure('inference', true)
    const onWorkerError = () => notifyFailure('inference')
    node.addEventListener('processorerror', onProcessorError)
    activeWorker.addEventListener('error', onWorkerError)
    // Safari может перевести контекст в 'interrupted' при звонке/фоновом
    // режиме; без resume граф молча стоит при живом воркере.
    const onContextStateChange = () => {
      if (!disposed && (ctx.state === 'interrupted' || ctx.state === 'suspended')) {
        void (ctx as AudioContext).resume?.().catch(() => {})
      }
    }
    ctx.addEventListener?.('statechange', onContextStateChange)

    const statsListeners = new Set<(stats: SmartNetStats) => void>()
    const stats: SmartNetStats = {
      model: SMARTNET_MODEL,
      ...(initialRuntime ? { runtime: initialRuntime } : {}),
      // The gate starts on the SmartNet auxiliary head alone. Silero is an
      // optional second opinion that connects in the background.
      ...(options.pauseSuppression ? { pauseSuppression: 'active' as const, vad: 'initializing' as const } : {}),
    }
    const notifyStats = (patch: SmartNetStats) => {
      Object.assign(stats, patch)
      if (import.meta.env.DEV) {
        console.debug('[smartnet]', stats)
      }
      for (const listener of statsListeners) listener(stats)
    }

    const channel = new MessageChannel()
    let workletConnected = false
    let workerConnected = false
    let finishChannel: ((ready: boolean) => void) | null = null
    const channelReady = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        finishChannel = null
        resolve(false)
      }, CHANNEL_TIMEOUT_MS)
      finishChannel = (ready) => {
        clearTimeout(timer)
        finishChannel = null
        resolve(ready)
      }
    })
    const confirmChannel = () => {
      if (workletConnected && workerConnected) finishChannel?.(true)
    }
    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; reason?: unknown; underruns?: number; queueBlocks?: number;
        lateBlocks?: number; playbackDelaySamples?: number; processedSamples?: number; underrunSamples?: number;
        bypassSamples?: number; sourceOriginFrame?: number; pauseGate?: SmartNetStats['pauseGate'] }
      if (data?.type === 'channel-ready') {
        workletConnected = true
        confirmChannel()
      } else if (data?.type === 'frame') {
        lastFrameAt = performance.now()
      } else if (data?.type === 'runtime-failure') {
        if (typeof data.playbackDelaySamples === 'number') notifyStats({ playbackDelaySamples: data.playbackDelaySamples })
        notifyFailure(data.reason)
      } else if (data?.type === 'stats') notifyStats({ underruns: data.underruns, queueBlocks: data.queueBlocks,
        lateBlocks: data.lateBlocks, playbackDelaySamples: data.playbackDelaySamples,
        processedSamples: data.processedSamples, underrunSamples: data.underrunSamples,
        bypassSamples: data.bypassSamples, sourceOriginFrame: data.sourceOriginFrame,
        ...(data.pauseGate ? { pauseGate: data.pauseGate,
          // A VAD-only failure no longer sets pauseGate.failure: the gate keeps
          // working on the model head. Only a broken model decision disables it.
          ...(data.pauseGate.failure ? { pauseSuppression: 'unavailable' as const }
            : stats.pauseSuppression === 'unavailable' ? { pauseSuppression: 'active' as const } : {}) } : {}) })
    }
    activeWorker.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; reason?: unknown; p50?: number; p95?: number; p99?: number; max?: number }
      if (data?.type === 'channel-ready') {
        workerConnected = true
        confirmChannel()
      } else if (data?.type === 'runtime-failure') notifyFailure(data.reason)
      else if (data?.type === 'metrics') notifyStats({ inferenceP50: data.p50, inferenceP95: data.p95, inferenceP99: data.p99, inferenceMax: data.max })
      else if (data?.type === 'model-loaded' && requestedModel) {
        node.port.postMessage({ type: 'RESET' })
        announceModel(requestedModel, 'ready')
      } else if (data?.type === 'model-error' && requestedModel) {
        announceModel(requestedModel, 'failed')
      }
    }
    // A reused Worker must not retain the previous call's experimental mode.
    activeWorker.postMessage({ type: 'connect', port: channel.port1, quietProtection, pauseSuppression: options.pauseSuppression === true }, [channel.port1])
    node.port.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2])
    if (!await channelReady) {
      node.port.onmessage = null
      activeWorker.onmessage = null
      node.removeEventListener('processorerror', onProcessorError)
      activeWorker.removeEventListener('error', onWorkerError)
      ctx.removeEventListener?.('statechange', onContextStateChange)
      untrackWorker(activeWorker)
      terminateWorker(activeWorker)
      node.disconnect()
      return null
    }

    let pauseWorker: { dispose(): void } | null = null
    if (options.pauseSuppression) {
      // Optional classifier: never delay microphone capture or the main model.
      // The worklet starts on the SmartNet head and switches to VAD+head when
      // this background connection succeeds.
      void connectSmartNetPauseWorker(node, runtimeOrigin(), state => notifyStats({ vad: state }))
        .then(worker => {
          pauseWorker = worker
          if (disposed) worker.dispose()
        })
        .catch(() => {})
    }
    return {
      node,
      bypass: () => {
        if (rendererStopped || disposed) return false
        node.port.postMessage({ type: 'BYPASS', reason: failureReason ?? 'unknown' })
        return true
      },
      playbackDelaySamples: () => stats.playbackDelaySamples ?? 0,
      onFailure(listener) {
        if (disposed) return () => {}
        failureListeners.add(listener)
        if (runtimeFailed) queueMicrotask(() => {
          if (!disposed && failureListeners.has(listener)) listener(failureReason)
        })
        else watch()
        return () => {
          failureListeners.delete(listener)
          if (failureListeners.size === 0) stopWatch()
        }
      },
      onStats(listener) {
        statsListeners.add(listener)
        listener({ ...stats })
        return () => statsListeners.delete(listener)
      },
      dispose() {
        if (disposed) return
        disposed = true
        stopWatch()
        failureListeners.clear()
        statsListeners.clear()
        pauseWorker?.dispose()
        node.port.postMessage({ type: 'DISCONNECT' })
        node.port.onmessage = null
        node.removeEventListener('processorerror', onProcessorError)
        activeWorker.removeEventListener('error', onWorkerError)
        ctx.removeEventListener?.('statechange', onContextStateChange)
        node.disconnect()
        untrackWorker(activeWorker)
        if (runtimeFailed) terminateWorker(activeWorker)
        else parkWorker(activeWorker)
      },
    }
  } catch {
    if (worker) terminateWorker(worker)
    return null
  }
}
