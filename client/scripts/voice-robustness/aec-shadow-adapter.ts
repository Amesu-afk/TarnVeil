import { LinearReturnEcho as Candidate } from './shared-selected-delay-return'

export const AEC_SHADOW_RATE = 48_000
export const AEC_SHADOW_HOP = 480
export const AEC_SHADOW_BRIDGE_SAMPLES = 480
export const AEC_SHADOW_COMMON_PREFIX_SAMPLES = 480
export const AEC_SHADOW_COMPENSATION_SAMPLES = AEC_SHADOW_COMMON_PREFIX_SAMPLES + AEC_SHADOW_BRIDGE_SAMPLES
export const AEC_SHADOW_IDENTITY_TOLERANCE = 1e-7

export interface AecShadowAdapterStats {
  state: string
  delaySamples: number | null
  updates: number
  selectedBlocks: number
  uncertainBlocks: number
  rejectedDelayMoves: number
  processedBlocks: number
  identityBlocks: number
  identityBlockIndices: number[]
  p50Ms: number | null
  p95Ms: number | null
  p99Ms: number | null
  maxMs: number | null
}

function percentile(sorted: number[], fraction: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)]
}

/**
 * Research-only adapter around the unchanged shared-selected-delay candidate.
 * The candidate already returns mic minus estimated echo. This adapter adds the
 * declared 480-sample worklet bridge and records causal, target-free diagnostics.
 */
export class AecShadowAdapter {
  private readonly candidate = new Candidate()
  private readonly produced = new Float32Array(AEC_SHADOW_HOP)
  private readonly delayed = new Float32Array(AEC_SHADOW_HOP)
  private readonly times: number[] = []
  private readonly identity: boolean[] = []
  private processedBlocks = 0

  process(reference: Float32Array, input: Float32Array, output: Float32Array): void {
    if (reference.length !== AEC_SHADOW_HOP || input.length !== AEC_SHADOW_HOP || output.length !== AEC_SHADOW_HOP) {
      throw new Error('AEC shadow expects fixed 480-sample blocks')
    }
    if (!reference.every(Number.isFinite) || !input.every(Number.isFinite)) throw new Error('AEC shadow received non-finite input')
    const started = performance.now()
    this.candidate.process(reference, input, this.produced)
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('AEC shadow timer failed')
    if (!this.produced.every(Number.isFinite)) throw new Error('AEC shadow produced non-finite audio')

    // Exact Worklet-style queue: the first result is available one 10 ms hop later.
    output.set(this.delayed)
    this.delayed.set(this.produced)
    let maximumDifference = 0
    for (let i = 0; i < AEC_SHADOW_HOP; i++) {
      maximumDifference = Math.max(maximumDifference, Math.abs(this.produced[i] - input[i]))
    }
    this.identity.push(maximumDifference <= AEC_SHADOW_IDENTITY_TOLERANCE)
    this.times.push(elapsed)
    this.processedBlocks++
  }

  reset(): void {
    this.candidate.reset()
    this.produced.fill(0)
    this.delayed.fill(0)
    this.times.length = 0
    this.identity.length = 0
    this.processedBlocks = 0
  }

  identityBlock(sourceBlock: number): boolean | null {
    return this.identity[sourceBlock] ?? null
  }

  stats(): AecShadowAdapterStats {
    const sorted = this.times.slice().sort((a, b) => a - b)
    return {
      state: this.candidate.state,
      delaySamples: this.candidate.delaySamples,
      updates: this.candidate.updates,
      selectedBlocks: this.candidate.selectedBlocks,
      uncertainBlocks: this.candidate.uncertainBlocks,
      rejectedDelayMoves: this.candidate.rejectedDelayMoves,
      processedBlocks: this.processedBlocks,
      identityBlocks: this.identity.filter(Boolean).length,
      identityBlockIndices: this.identity.flatMap((value, index) => value ? [index] : []),
      p50Ms: percentile(sorted, .5),
      p95Ms: percentile(sorted, .95),
      p99Ms: percentile(sorted, .99),
      maxMs: sorted.at(-1) ?? null,
    }
  }
}
