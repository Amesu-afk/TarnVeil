import workletUrl from './gtcrnWorklet.ts?worker&url'
import { appOrigin } from '../net/api'
import { waitForWorkletReady, workletBlobUrl } from './workletLoader'

// Сборка режима GTCRN: узел графа (AudioWorklet) и Worker с моделью соединяются
// выделенным MessageChannel. Главный поток только поднимает/гасит тракт и принимает
// состояние — аудиоблоки через него не ходят, поэтому отрисовка интерфейса не рвёт звук.

const NODE_NAME = 'tarnveil-gtcrn'
const READY_TIMEOUT_MS = 20_000
const CHANNEL_TIMEOUT_MS = 5_000
const registered = new WeakSet<BaseAudioContext>()

// Сколько держим отпущенный Worker прогретым. Рантайм onnx (13 МБ wasm) и модель
// поднимаются секундами, а при переходе из звонка в голосовую комнату (или между
// комнатами) захват пересобирается целиком: гасить их там и поднимать заново — это и
// секунды немого микрофона, и риск не уложиться в READY_TIMEOUT_MS и молча уехать на
// браузерное шумоподавление, то есть на слышимо другой звук. Держать же рантайм вечно
// незачем: вышел из голоса — через минуту память освобождается.
const IDLE_WORKER_TTL_MS = 60_000
let idleWorker: Worker | null = null
let idleWorkerTimer: ReturnType<typeof setTimeout> | null = null

function dropIdleWorker(): void {
  if (idleWorkerTimer) clearTimeout(idleWorkerTimer)
  idleWorkerTimer = null
  idleWorker?.terminate()
  idleWorker = null
}

// Отпустить Worker в «прогретый» резерв. Держим ровно один: второй в резерве не нужен,
// а память занимает.
function parkWorker(worker: Worker): void {
  worker.onmessage = null
  if (idleWorker) {
    worker.terminate()
    return
  }
  idleWorker = worker
  idleWorkerTimer = setTimeout(dropIdleWorker, IDLE_WORKER_TTL_MS)
}

// Забрать прогретый Worker, если он свободен. Состояние модели потоковое, поэтому
// новому захвату он достаётся сброшенным.
function takeIdleWorker(): Worker | null {
  const worker = idleWorker
  if (!worker) return null
  idleWorker = null
  if (idleWorkerTimer) clearTimeout(idleWorkerTimer)
  idleWorkerTimer = null
  worker.postMessage({ type: 'reset' })
  return worker
}

// Модель (0,5 МБ) и рантайм onnxruntime (~13 МБ, отдаётся сжатым brotli) лежат вне git
// и раздаются своим сервером, как ассеты DeepFilterNet: см. префикс /gtcrn/ в
// server/src/app.ts и скрипт client/scripts/fetch-gtcrn-assets.mjs.
function assetBase(): string {
  return `${appOrigin()}/gtcrn`
}

export interface GtcrnNode {
  node: AudioWorkletNode
  onFailure(listener: () => void): () => void
  dispose(): void
}

// null — среда не тянет или ассеты недоступны. Вызывающий строит граф без режима и
// показывает это в настройках честно, как и для остальных нейросетевых режимов.
export async function createGtcrnNode(ctx: BaseAudioContext): Promise<GtcrnNode | null> {
  if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) return null
  let worker: Worker | null = null
  try {
    if (!registered.has(ctx)) {
      await ctx.audioWorklet.addModule(await workletBlobUrl(workletUrl))
      registered.add(ctx)
    }
    const node = new AudioWorkletNode(ctx, NODE_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { enabled: true },
    })
    if (!await waitForWorkletReady(node, 5_000)) {
      node.disconnect()
      return null
    }

    // Прогретый рантайм от предыдущего захвата инициализировать заново не нужно —
    // именно это и делает переход между комнатами незаметным для звука.
    worker = takeIdleWorker()
    if (!worker) {
      worker = new Worker(new URL('./gtcrnWorker.ts', import.meta.url), { type: 'module' })
      const modelReady = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS)
        worker!.onmessage = (event: MessageEvent) => {
          const data = event.data as { type?: string }
          if (data?.type === 'ready') {
            clearTimeout(timer)
            resolve(true)
          } else if (data?.type === 'error') {
            clearTimeout(timer)
            resolve(false)
          }
        }
      })
      worker.postMessage({ type: 'init', assetBase: assetBase() })
      if (!await modelReady) {
        worker.terminate()
        node.disconnect()
        return null
      }
    }

    const activeWorker = worker
    const failureListeners = new Set<() => void>()
    let runtimeFailed = false
    let disposed = false
    const notifyFailure = () => {
      if (runtimeFailed || disposed) return
      runtimeFailed = true
      for (const listener of failureListeners) listener()
    }

    // Канал ставим ПОСЛЕ инициализации: до неё кадры считать всё равно нечем. Оба
    // конца передаются напрямую своим владельцам и больше главному потоку не принадлежат.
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
      const data = event.data as { type?: string }
      if (data?.type === 'channel-ready') {
        workletConnected = true
        confirmChannel()
      } else if (data?.type === 'runtime-failure') {
        notifyFailure()
      }
    }
    activeWorker.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string }
      if (data?.type === 'channel-ready') {
        workerConnected = true
        confirmChannel()
      } else if (data?.type === 'runtime-failure') {
        notifyFailure()
      }
    }
    activeWorker.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1])
    node.port.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2])
    if (!await channelReady) {
      node.port.onmessage = null
      activeWorker.onmessage = null
      activeWorker.terminate()
      node.disconnect()
      return null
    }

    return {
      node,
      onFailure(listener) {
        failureListeners.add(listener)
        if (runtimeFailed) queueMicrotask(listener)
        return () => failureListeners.delete(listener)
      },
      dispose() {
        disposed = true
        failureListeners.clear()
        node.port.onmessage = null
        node.disconnect()
        // Worker не гасим, а откладываем прогретым: следующий захват (смена комнаты,
        // устройства, фильтра) подхватит его мгновенно. Свой конец канала он закроет
        // сам, когда получит порт нового узла.
        parkWorker(activeWorker)
      },
    }
  } catch {
    worker?.terminate()
    return null
  }
}
