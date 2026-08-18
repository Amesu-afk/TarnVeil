/// <reference lib="webworker" />
// AudioWorklet-обёртка подавителя щелчков. Вся математика — в clickSuppression.ts,
// чтобы её можно было проверить тестами без Web Audio; здесь только буферы и порт.
import {
  ClickSuppressor,
  CLICK_SUPPRESSOR_NODE,
  type InputNoiseKind,
  type ClickSuppressionStrength,
} from './clickSuppression'
import { ClickSuppressorV2 } from './clickSuppressionV2'

declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

class ClickSuppressorProcessor extends AudioWorkletProcessor {
  private readonly suppressor: ClickSuppressor | ClickSuppressorV2
  private enabled = true
  private reportedDetections = 0
  // Starts where the suppressor starts, so nothing is announced until something
  // has actually been measured.
  private reportedLag = 0

  constructor(options?: {
    processorOptions?: { enabled?: boolean; strength?: ClickSuppressionStrength }
  }) {
    super()
    if (options?.processorOptions?.enabled === false) this.enabled = false
    const strength = options?.processorOptions?.strength ?? 'balanced'
    this.suppressor = strength === 'smartnet-v2'
      ? new ClickSuppressorV2(sampleRate)
      : new ClickSuppressor(sampleRate, strength)
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; enabled?: boolean; source?: InputNoiseKind }
      if (data?.type === 'enabled') this.enabled = data.enabled !== false
      else if (data?.type === 'RESET') {
        this.suppressor.reset()
        this.reportedDetections = 0
        this.port.postMessage({ type: 'detections', count: 0 })
      }
      else if (data?.type === 'input-noise') this.suppressor.hintInputNoise(data.source)
    }
    // Тот же протокол, что у шумодава: пока не пришло 'ready', вызывающий считает, что
    // узел не поднялся, и строит граф без него.
    this.port.postMessage({ type: 'ready' })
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
    this.suppressor.process(input, output)
    if (this.suppressor.detections !== this.reportedDetections) {
      this.reportedDetections = this.suppressor.detections
      this.port.postMessage({ type: 'detections', count: this.reportedDetections })
    }
    const suppressor = this.suppressor
    if ('measuredLagMs' in suppressor && suppressor.measuredLagMs !== this.reportedLag) {
      this.reportedLag = suppressor.measuredLagMs
      this.port.postMessage({ type: 'input-lag', milliseconds: this.reportedLag })
    }
    return true
  }
}

registerProcessor(CLICK_SUPPRESSOR_NODE, ClickSuppressorProcessor)

export {}
