/// <reference lib="webworker" />
declare const currentFrame: number
declare const registerProcessor: (name: string, processor: unknown) => void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

const SIZE = 4096
const MAX_CORRECTION = 2400

class ShadowReferenceAligner extends AudioWorkletProcessor {
  private readonly buffer = new Float32Array(SIZE)
  private total = 0
  private correction = 1200
  private changes = 0
  private readonly events: Array<{ frame: number; previous: number; correction: number; rawLag: number | null; targetLag: number | null }> = []

  constructor() {
    super()
    this.port.onmessage = event => {
      const data = event.data as { type?: string; correctionSamples?: number; rawLagSamples?: number; targetLagSamples?: number }
      if (data?.type === 'set-correction') {
        const next = Math.max(0, Math.min(MAX_CORRECTION, Math.round(Number(data.correctionSamples))))
        if (!Number.isFinite(next)) return
        const previous = this.correction
        this.correction = next
        if (next !== previous) {
          this.changes++
          this.events.push({ frame: currentFrame, previous, correction: next, rawLag: data.rawLagSamples ?? null, targetLag: data.targetLagSamples ?? null })
          if (this.events.length > 128) this.events.shift()
        }
        this.port.postMessage({ type: 'correction-applied', frame: currentFrame, previous, correction: next })
      } else if (data?.type === 'stats') {
        this.port.postMessage({ type: 'stats', correctionSamples: this.correction, changes: this.changes, events: this.events.slice(), inputSamples: this.total })
      }
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]?.[0]
    if (!output) return true
    const input = inputs[0]?.[0]
    for (let i = 0; i < output.length; i++) {
      const value = input?.[i] ?? 0
      this.buffer[this.total % SIZE] = value
      output[i] = this.buffer[(this.total - this.correction + SIZE) % SIZE]
      this.total++
    }
    return true
  }
}

registerProcessor('shadow-reference-aligner', ShadowReferenceAligner)
