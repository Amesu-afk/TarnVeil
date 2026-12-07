/// <reference lib="webworker" />
import { LinearReturnEcho } from '../shared-selected-delay-return'

declare const currentFrame: number
declare const registerProcessor: (name: string, processor: unknown) => void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

const HOP = 480
const BRIDGE_DELAY = 480
const QUEUE_SAMPLES = HOP * 2

class ShadowSelectedAec extends AudioWorkletProcessor {
  private readonly filter = new LinearReturnEcho()
  private readonly reference = new Float32Array(HOP)
  private readonly microphone = new Float32Array(HOP)
  private readonly result = new Float32Array(HOP)
  private readonly queue = new Float32Array(QUEUE_SAMPLES)
  private count = 0
  private read = 0
  private write = 0
  private available = 0
  private inputSamples = 0
  private totalBlocks = 0
  private blocksSinceReset = 0
  private resetCount = 0
  private failureCount = 0
  private bypassSamples = 0
  private lateBlocks = 0
  private maxProcessMs = 0
  private failure: string | null = null
  private firstProcessFrame: number | null = null
  private firstFrameAfterReset: number | null = null
  private lastProcessFrame: number | null = null
  private readonly timings: number[] = []

  constructor() {
    super()
    this.port.onmessage = event => {
      const data = event.data as { type?: string }
      if (data?.type === 'reset') this.reset()
      else if (data?.type === 'stats') this.reportStats()
    }
  }

  private reset(): void {
    this.filter.reset()
    this.reference.fill(0)
    this.microphone.fill(0)
    this.result.fill(0)
    this.queue.fill(0)
    this.count = 0
    this.read = 0
    this.write = 0
    this.available = 0
    this.inputSamples = 0
    this.blocksSinceReset = 0
    this.resetCount++
    this.failure = null
    this.firstFrameAfterReset = null
  }

  private reportStats(): void {
    this.port.postMessage({
      type: 'stats',
      state: this.failure ? 'failed' : this.filter.state,
      delaySamples: this.filter.delaySamples,
      adaptationUpdates: this.filter.updates,
      rejectedDelayMoves: this.filter.rejectedDelayMoves,
      selectedBlocks: this.filter.selectedBlocks,
      uncertainBlocks: this.filter.uncertainBlocks,
      selectorLower: this.filter.lower,
      selectorUpper: this.filter.upper,
      bridgeDelaySamples: BRIDGE_DELAY,
      queuedSamples: this.available,
      inputSamples: this.inputSamples,
      totalBlocks: this.totalBlocks,
      blocksSinceReset: this.blocksSinceReset,
      resetCount: this.resetCount,
      failureCount: this.failureCount,
      bypassSamples: this.bypassSamples,
      lateBlocks: this.lateBlocks,
      maxProcessMs: this.maxProcessMs,
      failure: this.failure,
      firstProcessFrame: this.firstProcessFrame,
      firstFrameAfterReset: this.firstFrameAfterReset,
      lastProcessFrame: this.lastProcessFrame,
      timings: this.timings.slice(),
    })
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]?.[0]
    if (!output) return true
    if (this.firstProcessFrame === null) this.firstProcessFrame = currentFrame
    if (this.firstFrameAfterReset === null) this.firstFrameAfterReset = currentFrame
    this.lastProcessFrame = currentFrame
    const reference = inputs[0]?.[0]
    const microphone = inputs[1]?.[0]

    for (let i = 0; i < output.length; i++) {
      const inputIndex = this.inputSamples++
      if (inputIndex >= BRIDGE_DELAY && this.available > 0) {
        output[i] = this.queue[this.read]
        this.read = (this.read + 1) % QUEUE_SAMPLES
        this.available--
      } else {
        output[i] = 0
      }

      this.reference[this.count] = reference?.[i] ?? 0
      this.microphone[this.count] = microphone?.[i] ?? 0
      if (++this.count !== HOP) continue

      const started = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
      if (this.failure) {
        this.result.set(this.microphone)
        this.bypassSamples += HOP
      } else {
        try {
          this.filter.process(this.reference, this.microphone, this.result)
          if (this.filter.state === 'failed') {
            this.failure = 'candidate-reported-failed'
            this.failureCount++
            this.result.set(this.microphone)
            this.bypassSamples += HOP
            this.port.postMessage({ type: 'failure', message: this.failure })
          }
        } catch (error) {
          this.failure = error instanceof Error ? error.message : String(error)
          this.failureCount++
          this.result.set(this.microphone)
          this.bypassSamples += HOP
          this.port.postMessage({ type: 'failure', message: this.failure })
        }
      }
      const elapsed = (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()) - started
      this.timings.push(elapsed)
      this.maxProcessMs = Math.max(this.maxProcessMs, elapsed)
      if (elapsed > 10) this.lateBlocks++
      this.count = 0
      this.totalBlocks++
      this.blocksSinceReset++
      for (let j = 0; j < HOP; j++) {
        this.queue[this.write] = this.result[j]
        this.write = (this.write + 1) % QUEUE_SAMPLES
        this.available++
      }
    }
    return true
  }
}

registerProcessor('shadow-selected-aec', ShadowSelectedAec)
