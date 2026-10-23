import { RawRing, SMARTNET_FRAME, SMARTNET_HOP } from './smartnetDsp'

interface TimedBlock { startSample: number; samples: Float32Array }
const HISTORY_SAMPLES = 4096
const MAX_BLOCKS = 8
const MAX_DELAY_SAMPLES = SMARTNET_HOP * 4 + (SMARTNET_FRAME - SMARTNET_HOP) + 128
const TRANSITION_SAMPLES = 96 // 2 ms at 48 kHz.

/** One source clock for processed audio and raw filler. Late results never rewind it. */
export class SmartNetPlayout {
  constructor(private readonly recycle?: (samples: Float32Array) => void, private readonly extraDelaySamples = 0) {}

  private release(block: TimedBlock | undefined): void {
    if (block) this.recycle?.(block.samples)
  }
  private readonly raw = new RawRing(HISTORY_SAMPLES)
  private readonly blocks: TimedBlock[] = []
  private rawOutput = new Float32Array(128)
  private inputSamples = 0
  private cursor: number | null = null
  private delay = 0
  private processed = false
  private residual = 0
  private transitionFrom = 0
  private transitionLeft = 0
  underruns = 0
  lateBlocks = 0
  // Count source samples with/without a model result, excluding startup padding.
  // The 2 ms seam blend can contain both sources; these count availability.
  processedSamples = 0
  underrunSamples = 0
  bypassSamples = 0

  get delaySamples(): number { return this.delay }
  get started(): boolean { return this.cursor !== null }
  get queuedBlocks(): number { return this.blocks.length }
  get sourcePosition(): number | null { return this.cursor }

  reset(): void {
    this.raw.reset()
    while (this.blocks.length) this.release(this.blocks.shift())
    this.inputSamples = 0
    this.cursor = null
    this.delay = 0
    this.processed = false
    this.residual = 0
    this.transitionFrom = 0
    this.transitionLeft = 0
    this.underruns = 0
    this.lateBlocks = 0
    this.processedSamples = 0
    this.underrunSamples = 0
    this.bypassSamples = 0
  }

  appendInput(input: Float32Array): void {
    this.raw.push(input)
    this.inputSamples += input.length
  }

  push(startSample: number, samples: Float32Array): void {
    if (this.cursor !== null && startSample + samples.length <= this.cursor) {
      this.lateBlocks++
      this.recycle?.(samples)
      return
    }
    this.blocks.push({ startSample, samples })
    while (this.blocks.length > MAX_BLOCKS) { this.release(this.blocks.shift()); this.lateBlocks++ }
  }

  bypass(): void { while (this.blocks.length) this.release(this.blocks.shift()) }

  render(output: Float32Array, bypass: boolean): void {
    const quantumStart = this.inputSamples - output.length
    if (this.cursor === null) {
      if (bypass) this.cursor = quantumStart
      else if (this.blocks.length) {
        // One fast first result does not predict the following inference cost.
        // Budget input collection, inference and one hop of delivery jitter.
        // Captured group traces missed 256-384 samples despite normal median
        // inference; a fixed 10 ms reserve covers those delivery bursts. Add
        // synthesis delay and one render quantum for the 480/128 phase.
        // Keep this clock fixed rather than increasing delay during a call.
        const synthesisDelay = Math.max(0, -this.blocks[0].startSample)
        const minimumDelay = SMARTNET_HOP * 3 + synthesisDelay + output.length + this.extraDelaySamples
        this.delay = Math.min(MAX_DELAY_SAMPLES, Math.max(minimumDelay,
          quantumStart - this.blocks[0].startSample + output.length))
        this.cursor = quantumStart - this.delay
      } else { output.fill(0); return }
    }
    if (this.rawOutput.length !== output.length) this.rawOutput = new Float32Array(output.length)
    this.raw.readAt(this.rawOutput, this.cursor)
    let missing = false
    for (let i = 0; i < output.length; i++) {
      const sample = this.cursor + i
      while (this.blocks.length && this.blocks[0].startSample + this.blocks[0].samples.length <= sample) this.release(this.blocks.shift())
      const block = bypass ? undefined : this.blocks[0]
      const available = !!block && sample >= block.startSample
      const raw = this.rawOutput[i]
      const targetResidual = available ? block.samples[sample - block.startSample] - raw : 0
      if (available !== this.processed) {
        this.processed = available
        this.transitionFrom = this.residual
        this.transitionLeft = TRANSITION_SAMPLES
      }
      // Decay the last correction at a seam without inserting past audio.
      const alpha = this.transitionLeft / TRANSITION_SAMPLES
      this.residual = this.transitionLeft > 0
        ? this.transitionFrom * alpha + targetResidual * (1 - alpha) : targetResidual
      if (this.transitionLeft > 0) this.transitionLeft--
      output[i] = raw + this.residual
      if (sample >= 0) {
        if (bypass) this.bypassSamples++
        else if (available) this.processedSamples++
        else { this.underrunSamples++; missing = true }
      }
    }
    this.cursor += output.length
    if (missing) this.underruns++
  }
}
