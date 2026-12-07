import { LinearReturnEcho } from './shared-selected-delay-return-v2'
import type { ColdStartStats } from './shared-selected-delay-return-v2'
import type { AecRestoreEvidence } from './echo-restoration-v2'

export const AEC_SHADOW_V2_RATE = 48_000
export const AEC_SHADOW_V2_HOP = 480
export const AEC_SHADOW_V2_BRIDGE_SAMPLES = 480
export const AEC_SHADOW_V2_COMMON_PREFIX_SAMPLES = 480
export const AEC_SHADOW_V2_COMPENSATION_SAMPLES = AEC_SHADOW_V2_COMMON_PREFIX_SAMPLES + AEC_SHADOW_V2_BRIDGE_SAMPLES
export const AEC_SHADOW_V2_IDENTITY_TOLERANCE = 1e-7

export interface AecShadowSidechainBuffersV2 {
  rawMic: Float32Array
  reference: Float32Array
}

export interface AecShadowAdapterStatsV2 {
  state: string
  delaySamples: number | null
  updates: number
  selectedBlocks: number
  uncertainBlocks: number
  rejectedDelayMoves: number
  preciseReturn: boolean
  coldConfirmed: boolean
  returnAbsent: boolean
  removedPower: number
  cold: ColdStartStats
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

const inactiveEvidence = (): AecRestoreEvidence => ({ preciseReturn: false, coldConfirmed: false, returnAbsent: true })

/**
 * Research-only v2 adapter. The AEC result, raw mic and reference all cross the
 * same fixed one-hop bridge. The returned evidence belongs to the delayed AEC
 * block written to output, not to the newly produced block.
 */
export class AecShadowAdapterV2 {
  private readonly candidate = new LinearReturnEcho()
  private readonly produced = new Float32Array(AEC_SHADOW_V2_HOP)
  private readonly delayedAec = new Float32Array(AEC_SHADOW_V2_HOP)
  private readonly delayedRaw = new Float32Array(AEC_SHADOW_V2_HOP)
  private readonly delayedReference = new Float32Array(AEC_SHADOW_V2_HOP)
  private delayedEvidence: AecRestoreEvidence | null = null
  private readonly times: number[] = []
  private readonly identity: boolean[] = []
  private processedBlocks = 0
  private disposed = false

  process(reference: Float32Array, input: Float32Array, output: Float32Array,
    sidechain?: AecShadowSidechainBuffersV2): AecRestoreEvidence {
    if (this.disposed) throw new Error('AEC shadow v2 adapter is disposed')
    if ([reference, input, output].some(samples => samples.length !== AEC_SHADOW_V2_HOP)) {
      throw new Error('AEC shadow v2 expects fixed 480-sample blocks')
    }
    if (sidechain && (sidechain.rawMic.length !== AEC_SHADOW_V2_HOP || sidechain.reference.length !== AEC_SHADOW_V2_HOP)) {
      throw new Error('AEC shadow v2 sidechain expects fixed 480-sample blocks')
    }
    if (!reference.every(Number.isFinite) || !input.every(Number.isFinite)) throw new Error('AEC shadow v2 received non-finite input')
    const started = performance.now()
    this.candidate.process(reference, input, this.produced)
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('AEC shadow v2 timer failed')
    if (!this.produced.every(Number.isFinite)) throw new Error('AEC shadow v2 produced non-finite audio')

    const evidence = this.delayedEvidence ?? inactiveEvidence()
    output.set(this.delayedAec)
    if (sidechain) {
      sidechain.rawMic.set(this.delayedRaw)
      sidechain.reference.set(this.delayedReference)
    }
    this.delayedAec.set(this.produced)
    this.delayedRaw.set(input)
    this.delayedReference.set(reference)
    this.delayedEvidence = { preciseReturn: this.candidate.preciseReturn,
      coldConfirmed: this.candidate.coldConfirmed, returnAbsent: this.candidate.returnAbsent }

    let maximumDifference = 0
    for (let i = 0; i < AEC_SHADOW_V2_HOP; i++) {
      maximumDifference = Math.max(maximumDifference, Math.abs(this.produced[i] - input[i]))
    }
    this.identity.push(maximumDifference <= AEC_SHADOW_V2_IDENTITY_TOLERANCE)
    this.times.push(elapsed)
    this.processedBlocks++
    return evidence
  }

  reset(): void {
    this.candidate.reset()
    this.produced.fill(0); this.delayedAec.fill(0); this.delayedRaw.fill(0); this.delayedReference.fill(0)
    this.delayedEvidence = null
    this.times.length = 0; this.identity.length = 0
    this.processedBlocks = 0
  }

  dispose(): void {
    this.reset()
    this.disposed = true
  }

  stats(): AecShadowAdapterStatsV2 {
    const sorted = this.times.slice().sort((a, b) => a - b)
    return {
      state: this.candidate.state,
      delaySamples: this.candidate.delaySamples,
      updates: this.candidate.updates,
      selectedBlocks: this.candidate.selectedBlocks,
      uncertainBlocks: this.candidate.uncertainBlocks,
      rejectedDelayMoves: this.candidate.rejectedDelayMoves,
      preciseReturn: this.candidate.preciseReturn,
      coldConfirmed: this.candidate.coldConfirmed,
      returnAbsent: this.candidate.returnAbsent,
      removedPower: this.candidate.removedPower,
      cold: this.candidate.coldStats,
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
