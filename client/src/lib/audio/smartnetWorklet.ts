/// <reference lib="webworker" />
// Realtime edge of SmartNet. It accumulates exact 10 ms model hops and sends
// them directly to the inference Worker. Model failures open passthrough at
// once; ordinary Worker scheduling jitter is absorbed by a small buffer.
import { JitterBuffer } from './gtcrnDsp'
import { RawRing, SMARTNET_HOP, SMARTNET_SUBFRAME_DELAY } from './smartnetDsp'

const NODE_NAME = 'tarnveil-smartnet'
const STARTUP_TIMEOUT_BLOCKS = 75
// Стартуем с одного кадра (10 мс) вместо двух: инференс укладывается в бюджет с запасом
// (замерено p50 3.8 / p95 4.4 мс при 10 мс кадра), поэтому запаса в один кадр хватает.
// Если машина всё-таки не успевает, буфер сам подрастёт по опустошению (до 4) и откатится
// назад в паузе, а сам аварийный проход теперь идёт задержанным сырым звуком без скачка —
// то есть цена ошибочно низкого старта больше не щелчок, а лишь возможный рост очереди.
const STARTUP_BUFFER_BLOCKS = 1
const MAX_BUFFER_BLOCKS = 4
// Кольцу сырого звука хватает максимальной задержки тракта: синтез (304) + предельная
// очередь (4 блока по 480) плюс запас на квант. 4096 покрывает с полем.
const RAW_RING_CAPACITY = 4096
// Раз в ~1 с (квант 128 отсч → ~2.67 мс) шлём наверх счётчики для диагностики.
const STATS_EVERY_BLOCKS = 375

type RuntimeFailureReason = 'overrun' | 'inference' | 'startup-timeout' | 'unknown'

declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

class SmartNetProcessor extends AudioWorkletProcessor {
  private readonly pending = new Float32Array(SMARTNET_HOP)
  private pendingFill = 0
  private readonly jitter = new JitterBuffer(STARTUP_BUFFER_BLOCKS, MAX_BUFFER_BLOCKS)
  // Сырой звук про запас для аварийного прохода — отдаём его задержанным на задержку
  // тракта, а не свежим, чтобы подмена шла без скачка во времени (см. RawRing).
  private readonly rawRing = new RawRing(RAW_RING_CAPACITY)
  private audioPort: MessagePort | null = null
  private receivedProcessedAudio = false
  private receivedBlocks = 0
  private sentBlocks = 0
  private bypass = false
  // Диагностика: сколько раз буфер опоздал и когда пора слать сводку наверх.
  private underruns = 0
  private statsCountdown = STATS_EVERY_BLOCKS

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; port?: MessagePort }
      if (data?.type === 'connect' && data.port) {
        this.audioPort?.close()
        this.audioPort = data.port
        this.audioPort.onmessage = (message) => this.handleWorkerMessage(message)
        this.audioPort.start()
        this.port.postMessage({ type: 'channel-ready' })
      } else if (data?.type === 'RESET') {
        this.reset()
        this.audioPort?.postMessage({ type: 'reset' })
      }
    }
    this.port.postMessage({ type: 'ready' })
  }

  private handleWorkerMessage(event: MessageEvent): void {
    const data = event.data as { type?: string; samples?: Float32Array; reason?: RuntimeFailureReason }
    if (data?.type === 'block' && data.samples && !this.bypass) {
      this.jitter.push(data.samples)
      this.receivedBlocks++
      this.receivedProcessedAudio = this.receivedBlocks >= STARTUP_BUFFER_BLOCKS
    } else if (data?.type === 'runtime-failure') {
      this.failOpen(data.reason ?? 'unknown')
    }
  }

  private reset(): void {
    this.jitter.reset()
    this.rawRing.reset()
    this.pendingFill = 0
    this.receivedProcessedAudio = false
    this.receivedBlocks = 0
    this.sentBlocks = 0
    this.bypass = false
    this.underruns = 0
    this.statsCountdown = STATS_EVERY_BLOCKS
  }

  private failOpen(reason: RuntimeFailureReason): void {
    if (this.bypass) return
    this.bypass = true
    this.jitter.reset()
    this.port.postMessage({ type: 'runtime-failure', reason })
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (!output) return true
    if (!input) {
      output.fill(0)
      return true
    }
    if (!this.audioPort || this.bypass) {
      output.set(input)
      return true
    }

    for (let i = 0; i < input.length; i++) {
      this.pending[this.pendingFill++] = input[i]
      if (this.pendingFill === SMARTNET_HOP) {
        const block = new Float32Array(this.pending)
        this.audioPort.postMessage({ type: 'block', samples: block }, [block.buffer])
        this.pendingFill = 0
        this.sentBlocks++
      }
    }
    // Копим сырой звук про запас — история нужна ещё до первого обработанного блока.
    this.rawRing.push(input)
    this.reportStats()

    if (!this.receivedProcessedAudio) {
      output.set(input)
      if (this.sentBlocks >= STARTUP_TIMEOUT_BLOCKS) this.failOpen('startup-timeout')
      return true
    }
    if (!this.jitter.read(output)) {
      // A single late Worker delivery is not a model failure. JitterBuffer
      // increases its target automatically; keep the microphone live while it
      // refills instead of disabling SmartNet for the rest of the session.
      this.underruns++
      // Свежий сырой звук здесь дал бы скачок во времени на всю задержку тракта.
      // Отдаём сырой, задержанный ровно на неё: синтез (304) + текущая глубина
      // очереди. Если истории ещё мало — падаем на прежнее поведение.
      const delaySamples = SMARTNET_SUBFRAME_DELAY + this.jitter.targetBlocks * SMARTNET_HOP
      if (!this.rawRing.readDelayed(output, delaySamples)) output.set(input)
    }
    return true
  }

  private reportStats(): void {
    if (--this.statsCountdown > 0) return
    this.statsCountdown = STATS_EVERY_BLOCKS
    this.port.postMessage({
      type: 'stats',
      underruns: this.underruns,
      queueBlocks: this.jitter.targetBlocks,
    })
  }
}

registerProcessor(NODE_NAME, SmartNetProcessor)

export {}
