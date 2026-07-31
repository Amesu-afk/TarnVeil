/// <reference lib="webworker" />
// AudioWorklet-обёртка подавителя щелчков. Вся математика — в clickSuppression.ts,
// чтобы её можно было проверить тестами без Web Audio; здесь только буферы и порт.
import {
  ClickSuppressor,
  CLICK_SUPPRESSOR_NODE,
  type InputNoiseKind,
  type ClickSuppressionStrength,
} from './clickSuppression'

declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

class ClickSuppressorProcessor extends AudioWorkletProcessor {
  private readonly suppressor: ClickSuppressor
  private enabled = true

  constructor(options?: {
    processorOptions?: { enabled?: boolean; strength?: ClickSuppressionStrength }
  }) {
    super()
    if (options?.processorOptions?.enabled === false) this.enabled = false
    this.suppressor = new ClickSuppressor(sampleRate, options?.processorOptions?.strength)
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; enabled?: boolean; source?: InputNoiseKind }
      if (data?.type === 'enabled') this.enabled = data.enabled !== false
      else if (data?.type === 'RESET') this.suppressor.reset()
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
    return true
  }
}

registerProcessor(CLICK_SUPPRESSOR_NODE, ClickSuppressorProcessor)

export {}
