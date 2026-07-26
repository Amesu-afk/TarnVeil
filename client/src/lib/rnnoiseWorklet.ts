/// <reference lib="webworker" />
// AudioWorklet со «своим» шумоподавлением: нейросеть RNNoise (Xiph, та же, что в Jitsi),
// собранная в WebAssembly. В отличие от браузерного шумодава давит не только ровный фон,
// но и клавиатуру, щелчки и голоса на заднем плане — во время речи, а не только в паузах.
//
// Модуль исполняется в аудиопотоке, поэтому здесь нельзя ни fetch, ни async-загрузки:
// берём СИНХРОННУЮ сборку wasm (base64 внутри JS), её можно инициализировать прямо здесь.
import createRNNWasmModuleSync from '@jitsi/rnnoise-wasm/dist/rnnoise-sync'
import { alignedAudioStartupDelay } from './audioTuning'

// RNNoise работает строго на 48 кГц кадрами по 480 сэмплов (10 мс) и ждёт значения
// в шкале int16, а не -1..1 — отсюда масштабирование.
const FRAME = 480
const RENDER_QUANTUM = 128
// Seed the output FIFO with one quantum-aligned RNNoise frame of silence.
// Without this fixed delay, 480-sample model frames periodically leave only
// 96 samples for a 128-sample render block and insert a 32-sample hole.
const STARTUP_DELAY = alignedAudioStartupDelay(FRAME, RENDER_QUANTUM)
const INT16_SCALE = 32768

declare const sampleRate: number
declare const currentTime: number
declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

interface RnnoiseModule {
  _rnnoise_create(model: number): number
  _rnnoise_destroy(state: number): void
  _rnnoise_process_frame(state: number, out: number, input: number): number
  _malloc(size: number): number
  _free(ptr: number): void
  HEAPF32: Float32Array
}

class NoiseSuppressorProcessor extends AudioWorkletProcessor {
  private module: RnnoiseModule | null = null
  private state = 0
  private inPtr = 0
  private outPtr = 0
  private enabled = true
  private failed = false

  // Входной кадр копим до 480 сэмплов, выход отдаём из кольца: рендер-квант браузера —
  // 128 сэмплов, он с длиной кадра RNNoise не совпадает.
  private readonly pending = new Float32Array(FRAME)
  private pendingFill = 0
  private readonly ring = new Float32Array(FRAME * 4)
  private ringRead = 0
  private ringWrite = STARTUP_DELAY
  private ringSize = STARTUP_DELAY

  // processorOptions читаем синхронно при создании: сообщение через port доходит
  // асинхронно и в офлайн-рендере (проверки, тесты) опаздывает к началу обработки.
  constructor(options?: { processorOptions?: { enabled?: boolean } }) {
    super()
    if (options?.processorOptions?.enabled === false) this.enabled = false
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; enabled?: boolean }
      if (data?.type === 'enabled') this.enabled = data.enabled !== false
    }
    try {
      // Частота контекста задаётся при его создании; если она не 48 кГц, RNNoise
      // молча испортит звук — лучше честно не включаться.
      if (sampleRate !== 48000) throw new Error(`RNNoise требует 48 кГц, получено ${sampleRate}`)
      const module = createRNNWasmModuleSync() as unknown as RnnoiseModule
      this.state = module._rnnoise_create(0)
      this.inPtr = module._malloc(FRAME * 4)
      this.outPtr = module._malloc(FRAME * 4)
      this.module = module
      this.port.postMessage({ type: 'ready' })
    } catch (error) {
      this.failed = true
      this.port.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  private denoiseFrame(): void {
    const module = this.module
    if (!module) return
    const heap = module.HEAPF32
    const inOffset = this.inPtr >> 2
    for (let i = 0; i < FRAME; i++) heap[inOffset + i] = this.pending[i] * INT16_SCALE
    module._rnnoise_process_frame(this.state, this.outPtr, this.inPtr)
    const outOffset = this.outPtr >> 2
    for (let i = 0; i < FRAME; i++) {
      this.ring[this.ringWrite] = module.HEAPF32[outOffset + i] / INT16_SCALE
      this.ringWrite = (this.ringWrite + 1) % this.ring.length
      if (this.ringSize < this.ring.length) this.ringSize++
      else this.ringRead = (this.ringRead + 1) % this.ring.length // переполнение: роняем самое старое
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (!output) return true
    if (!input) {
      output.fill(0)
      return true
    }
    // Пропускаем звук как есть, если шумодав выключен или не поднялся: лучше живой
    // микрофон с шумом, чем тишина.
    if (!this.enabled || this.failed || !this.module) {
      output.set(input)
      return true
    }

    for (let i = 0; i < input.length; i++) {
      this.pending[this.pendingFill++] = input[i]
      if (this.pendingFill === FRAME) {
        this.denoiseFrame()
        this.pendingFill = 0
      }
    }

    for (let i = 0; i < output.length; i++) {
      if (this.ringSize === 0) {
        output[i] = 0 // первые ~10 мс, пока не набрался первый кадр
        continue
      }
      output[i] = this.ring[this.ringRead]
      this.ringRead = (this.ringRead + 1) % this.ring.length
      this.ringSize--
    }
    return true
  }
}

registerProcessor('tarnveil-noise-suppressor', NoiseSuppressorProcessor)

export {}
