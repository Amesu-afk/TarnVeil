/// <reference lib="webworker" />
// Инференс GTCRN. Живёт в Worker, а не в AudioWorklet, и это вынужденно:
// onnxruntime-web в AudioWorkletGlobalScope не заводится — сборка рантайма ожидает
// глобальный `self` и зовёт `os.cpus()`, которых там нет (microsoft/onnxruntime#13072,
// открыт с 2022 года). Поэтому воркет только гоняет кадры, а считает Worker.
//
// AudioWorklet соединён с этим Worker напрямую через MessageChannel: главный поток
// не участвует в доставке кадров и не может задержать звук долгим React-рендером.
//
// Полоса при этом не теряется, хотя модель и работает на 16 кГц: всё выше 8 кГц она не
// видит вовсе, поэтому верх идёт мимо неё отдельным путём и приглушается ровно настолько,
// насколько модель приглушила свой верхний край (см. HighBandPath в gtcrnDsp.ts).
import * as ort from 'onnxruntime-web/wasm'
import {
  BINS,
  BLOCK_48K,
  Downsampler,
  HighBandPath,
  highBandGain,
  HOP,
  StftFramer,
  Upsampler,
} from './gtcrnDsp'

// Формы рекуррентных кэшей заданы экспортом модели (stream/gtcrn_stream.py в репозитории
// GTCRN) и менять их нельзя: они часть контракта графа.
const CONV_CACHE_DIMS = [2, 1, 16, 16, 33]
const TRA_CACHE_DIMS = [2, 3, 1, 1, 16]
const INTER_CACHE_DIMS = [2, 1, 33, 16]

const size = (dims: number[]) => dims.reduce((product, dim) => product * dim, 1)

// Приглушаем верх сразу, отпускаем плавно (около 60 мс): резкий возврат слышен как
// «дыхание» фона на каждой паузе.
const HIGH_GAIN_RELEASE = 0.25

let session: ort.InferenceSession | null = null
const downsampler = new Downsampler()
const upsampler = new Upsampler()
const framer = new StftFramer()
const highBand = new HighBandPath()
let highGain = 1

const spectrum = new Float32Array(BINS * 2)
const modelBlock = new Float32Array(HOP)
// Тип с ArrayBufferLike, а не с ArrayBuffer: массивы кэшей приходят обратно из тензоров
// onnxruntime, а те объявлены шире (буфер может быть и разделяемым).
let convCache: Float32Array<ArrayBufferLike> = new Float32Array(size(CONV_CACHE_DIMS))
let traCache: Float32Array<ArrayBufferLike> = new Float32Array(size(TRA_CACHE_DIMS))
let interCache: Float32Array<ArrayBufferLike> = new Float32Array(size(INTER_CACHE_DIMS))

// Кадры приходят каждые 16 мс, инференс занимает считаные миллисекунды — но если он
// вдруг отстанет, очередь обязана не расти, а рваться: лучше пропустить кадр, чем
// копить задержку до бесконечности.
let busy = false
let audioPort: MessagePort | null = null
let runtimeFailed = false

function reportRuntimeFailure(reason: 'overrun' | 'inference'): void {
  if (runtimeFailed) return
  runtimeFailed = true
  // Worklet переключится в passthrough сразу; главное окно обновит состояние в UI и
  // пересоздаст захват с браузерным шумоподавлением.
  audioPort?.postMessage({ type: 'runtime-failure', reason })
  self.postMessage({ type: 'runtime-failure', reason })
}

function resetState(): void {
  downsampler.reset()
  upsampler.reset()
  framer.reset()
  highBand.reset()
  highGain = 1
  convCache = new Float32Array(size(CONV_CACHE_DIMS))
  traCache = new Float32Array(size(TRA_CACHE_DIMS))
  interCache = new Float32Array(size(INTER_CACHE_DIMS))
}

async function initialize(assetBase: string): Promise<void> {
  // Рантайм раздаём со своего origin, как и ассеты DeepFilterNet: ходить из звонка на
  // чужой CDN нельзя ни по приватности, ни по надёжности.
  ort.env.wasm.wasmPaths = `${assetBase}/ort/`
  // Один поток: многопоточный рантайм требует SharedArrayBuffer, а тот — заголовков
  // COOP/COEP на весь сайт, которые ломают загрузку сторонних картинок и превью.
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  session = await ort.InferenceSession.create(`${assetBase}/gtcrn_simple.onnx`, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
  resetState()
}

async function processBlock(input: Float32Array): Promise<Float32Array | null> {
  const active = session
  if (!active) return null

  downsampler.process(input, modelBlock)
  framer.analyze(modelBlock, spectrum)

  const outputs = await active.run({
    mix: new ort.Tensor('float32', spectrum, [1, BINS, 1, 2]),
    conv_cache: new ort.Tensor('float32', convCache, CONV_CACHE_DIMS),
    tra_cache: new ort.Tensor('float32', traCache, TRA_CACHE_DIMS),
    inter_cache: new ort.Tensor('float32', interCache, INTER_CACHE_DIMS),
  })

  // Кэши закольцовываем: модель потоковая, без них каждый кадр считался бы «с нуля».
  convCache = outputs.conv_cache_out.data as Float32Array
  traCache = outputs.tra_cache_out.data as Float32Array
  interCache = outputs.inter_cache_out.data as Float32Array

  const enhanced = outputs.enh.data as Float32Array
  framer.synthesize(enhanced, modelBlock)
  const output = new Float32Array(BLOCK_48K)
  upsampler.process(modelBlock, output)

  // Верхняя полоса: модель её не видит, поэтому она идёт мимо и приглушается настолько
  // же, насколько модель приглушила свой верхний край.
  const target = highBandGain(spectrum, enhanced)
  highGain = target < highGain ? target : highGain + (target - highGain) * HIGH_GAIN_RELEASE
  highBand.mixInto(input, highGain, output)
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
    // Один блок уже занимает больше положенных 16 мс. Продолжать с дырой и
    // разъехавшимся рекуррентным состоянием хуже, чем немедленно открыть passthrough.
    reportRuntimeFailure('overrun')
    return
  }
  busy = true
  try {
    const output = await processBlock(data.samples)
    if (output) audioPort?.postMessage({ type: 'block', samples: output }, [output.buffer])
  } catch {
    reportRuntimeFailure('inference')
  } finally {
    busy = false
  }
}

self.onmessage = async (event: MessageEvent) => {
  const data = event.data as { type?: string; assetBase?: string; port?: MessagePort }
  if (data?.type === 'init') {
    try {
      await initialize(data.assetBase ?? '')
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
  }
}

export {}
