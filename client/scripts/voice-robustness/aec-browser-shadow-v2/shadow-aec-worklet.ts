/// <reference lib="webworker" />
import { ShadowPolicyCandidate } from './shadow-policy-candidate'

declare const currentFrame: number
declare const registerProcessor: (name: string, processor: unknown) => void
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

const HOP = 480
const BRIDGE_DELAY = 480
const QUEUE_SAMPLES = HOP * 2

class ShadowV2Aec extends AudioWorkletProcessor {
  private readonly candidate = new ShadowPolicyCandidate()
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
  private frameGaps = 0
  private maxFrameGap = 0
  private identityBlocks = 0
  private nonIdentitySamples = 0
  private failure: string | null = null
  private firstProcessFrame: number | null = null
  private firstFrameAfterReset: number | null = null
  private lastProcessFrame: number | null = null
  private previousProcessFrame: number | null = null
  private readonly evidenceEnabled: boolean

  constructor(options?: { processorOptions?: { evidenceEnabled?: boolean } }) {
    super()
    this.evidenceEnabled = options?.processorOptions?.evidenceEnabled !== false
    this.port.onmessage = event => {
      const data = event.data as { type?: string }
      if (data?.type === 'reset') this.reset()
      else if (data?.type === 'stats') this.reportStats()
    }
  }

  private reset(): void {
    this.candidate.reset()
    this.reference.fill(0)
    this.microphone.fill(0)
    this.result.fill(0)
    this.queue.fill(0)
    this.count = this.read = this.write = this.available = this.inputSamples = this.blocksSinceReset = 0
    this.resetCount++
    this.failure = null
    this.firstFrameAfterReset = null
    this.identityBlocks = this.nonIdentitySamples = this.lateBlocks = this.frameGaps = this.maxFrameGap = 0
  }

  private reportStats(): void {
    this.port.postMessage({
      type: 'stats',
      state: this.failure ? 'failed' : this.candidate.state,
      delaySamples: this.candidate.delaySamples,
      adaptationUpdates: this.candidate.updates,
      coldConfirmed: this.candidate.coldConfirmed,
      preciseReturn: this.candidate.preciseReturn,
      returnAbsent: this.candidate.returnAbsent,
      removedPower: this.candidate.removedPower,
      bridgeDelaySamples: BRIDGE_DELAY,
      queuedSamples: this.available,
      inputSamples: this.inputSamples,
      totalBlocks: this.totalBlocks,
      blocksSinceReset: this.blocksSinceReset,
      resetCount: this.resetCount,
      failureCount: this.failureCount,
      bypassSamples: this.bypassSamples,
      lateBlocks: this.lateBlocks,
      frameGaps: this.frameGaps,
      maxFrameGap: this.maxFrameGap,
      identityBlocks: this.identityBlocks,
      nonIdentitySamples: this.nonIdentitySamples,
      failure: this.failure,
      firstProcessFrame: this.firstProcessFrame,
      firstFrameAfterReset: this.firstFrameAfterReset,
      lastProcessFrame: this.lastProcessFrame,
      timing: this.candidate.timingStats,
    })
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]?.[0]
    if (!output) return true
    if (this.firstProcessFrame === null) this.firstProcessFrame = currentFrame
    if (this.firstFrameAfterReset === null) this.firstFrameAfterReset = currentFrame
    if (this.previousProcessFrame !== null && currentFrame - this.previousProcessFrame !== output.length) {
      this.frameGaps++
      this.maxFrameGap = Math.max(this.maxFrameGap, currentFrame - this.previousProcessFrame - output.length)
    }
    this.previousProcessFrame = currentFrame
    this.lastProcessFrame = currentFrame + output.length
    const reference = inputs[0]?.[0]
    const microphone = inputs[1]?.[0]

    for (let i = 0; i < output.length; i++) {
      const inputIndex = this.inputSamples++
      if (inputIndex >= BRIDGE_DELAY && this.available > 0) {
        output[i] = this.queue[this.read]
        this.read = (this.read + 1) % QUEUE_SAMPLES
        this.available--
      } else output[i] = 0

      this.reference[this.count] = reference?.[i] ?? 0
      this.microphone[this.count] = microphone?.[i] ?? 0
      if (++this.count !== HOP) continue

      const started = performance.now()
      if (this.failure) {
        this.result.set(this.microphone)
        this.bypassSamples += HOP
      } else {
        try {
          this.candidate.process(this.reference, this.microphone, this.result)
          if (this.evidenceEnabled) this.port.postMessage({
            type: 'evidence',
            block: this.totalBlocks,
            coldConfirmed: this.candidate.coldConfirmed,
            preciseReturn: this.candidate.preciseReturn,
            returnAbsent: this.candidate.returnAbsent,
            removedPower: this.candidate.removedPower,
          })
          let nonIdentity = 0
          for (let j = 0; j < HOP; j++) if (!Object.is(this.result[j], this.microphone[j])) nonIdentity++
          if (nonIdentity === 0) this.identityBlocks++
          else this.nonIdentitySamples += nonIdentity
          if (this.candidate.state === 'failed') {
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
      const elapsed = performance.now() - started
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

registerProcessor('shadow-v2-aec', ShadowV2Aec)
