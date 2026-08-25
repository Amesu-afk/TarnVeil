/// <reference lib="webworker" />

const NODE_NAME = 'tarnveil-pcm-capture'
const CHUNK_SAMPLES = 2_048

declare function registerProcessor(name: string, ctor: unknown): void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private chunk = new Float32Array(CHUNK_SAMPLES)
  private fill = 0
  private capturing = true

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string }
      if (data?.type === 'RESET_CAPTURE') {
        this.fill = 0
        this.capturing = true
        this.port.postMessage({ type: 'capture-reset' })
      } else if (data?.type === 'STOP_CAPTURE') {
        this.flush()
        this.capturing = false
        this.port.postMessage({ type: 'capture-stopped' })
      }
    }
    this.port.postMessage({ type: 'ready' })
  }

  private flush(): void {
    if (this.fill <= 0) return
    const copy = this.chunk.slice(0, this.fill)
    this.port.postMessage({ type: 'chunk', samples: copy }, [copy.buffer])
    this.fill = 0
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (output) {
      if (input) output.set(input)
      else output.fill(0)
    }
    if (!input || !this.capturing) return true

    let offset = 0
    while (offset < input.length) {
      const count = Math.min(input.length - offset, this.chunk.length - this.fill)
      this.chunk.set(input.subarray(offset, offset + count), this.fill)
      this.fill += count
      offset += count
      if (this.fill === this.chunk.length) this.flush()
    }
    return true
  }
}

registerProcessor(NODE_NAME, PcmCaptureProcessor)

export {}
