/// <reference lib="webworker" />
// Аудиочасть режима GTCRN: сам расчёт идёт в Worker (см. gtcrnWorker.ts), а кадры
// передаются ему напрямую по MessagePort. Если Worker не успел или упал, узел немедленно
// открывает passthrough: потерять шумоподавление безопаснее, чем потерять микрофон.
import { BLOCK_48K, JitterBuffer } from './gtcrnDsp'

const NODE_NAME = 'tarnveil-gtcrn'
const STARTUP_TIMEOUT_BLOCKS = 4

declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

class GtcrnProcessor extends AudioWorkletProcessor {
  private readonly pending = new Float32Array(BLOCK_48K)
  private pendingFill = 0
  private readonly jitter = new JitterBuffer()
  private enabled = true
  private audioPort: MessagePort | null = null
  private receivedProcessedAudio = false
  private sentBlocks = 0
  private bypass = false

  constructor(options?: { processorOptions?: { enabled?: boolean } }) {
    super()
    if (options?.processorOptions?.enabled === false) this.enabled = false
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; enabled?: boolean; port?: MessagePort }
      if (data?.type === 'connect' && data.port) {
        this.audioPort?.close()
        this.audioPort = data.port
        this.audioPort.onmessage = (message) => this.handleWorkerMessage(message)
        this.audioPort.start()
        this.port.postMessage({ type: 'channel-ready' })
      } else if (data?.type === 'enabled') {
        this.enabled = data.enabled !== false
      } else if (data?.type === 'RESET') {
        this.reset()
        this.audioPort?.postMessage({ type: 'reset' })
      }
    }
    this.port.postMessage({ type: 'ready' })
  }

  private handleWorkerMessage(event: MessageEvent): void {
    const data = event.data as { type?: string; samples?: Float32Array }
    if (data?.type === 'block' && data.samples && !this.bypass) {
      this.receivedProcessedAudio = true
      this.jitter.push(data.samples)
    } else if (data?.type === 'runtime-failure') {
      this.failOpen()
    }
  }

  private reset(): void {
    this.jitter.reset()
    this.pendingFill = 0
    this.receivedProcessedAudio = false
    this.sentBlocks = 0
    this.bypass = false
  }

  private failOpen(): void {
    if (this.bypass) return
    this.bypass = true
    this.jitter.reset()
    this.port.postMessage({ type: 'runtime-failure' })
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (!output) return true
    if (!input) {
      output.fill(0)
      return true
    }
    if (!this.enabled) {
      output.set(input)
      return true
    }

    if (!this.audioPort || this.bypass) {
      output.set(input)
      return true
    }

    // Накопить блок и отдать напрямую Worker'у.
    for (let i = 0; i < input.length; i++) {
      this.pending[this.pendingFill++] = input[i]
      if (this.pendingFill === BLOCK_48K) {
        const block = new Float32Array(this.pending)
        this.audioPort.postMessage({ type: 'block', samples: block }, [block.buffer])
        this.pendingFill = 0
        this.sentBlocks++
      }
    }

    // До первого ответа пропускаем исходный звук: запуск модели не должен обрезать
    // начало фразы. Если за четыре блока Worker так и не ответил, остаёмся в bypass.
    if (!this.receivedProcessedAudio) {
      output.set(input)
      if (this.sentBlocks >= STARTUP_TIMEOUT_BLOCKS) this.failOpen()
      return true
    }

    // После начала обработанного потока единственный underrun означает, что realtime
    // бюджет уже сорван. Не выдаём тишину и не прыгаем между временными шкалами — до
    // пересоздания захвата остаёмся в passthrough.
    if (!this.jitter.read(output)) {
      this.failOpen()
      output.set(input)
    }
    return true
  }
}

registerProcessor(NODE_NAME, GtcrnProcessor)

export {}
