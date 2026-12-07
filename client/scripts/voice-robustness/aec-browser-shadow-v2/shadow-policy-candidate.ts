import { LinearReturnEcho as PolicyCandidate } from '../shared-selected-delay-return-v2'

// Harness-only timing/telemetry adapter. Policy implementation and weights are
// owned by the separate policy-v2 files and are consumed without modification.
export class ShadowPolicyCandidate {
  private readonly candidate = new PolicyCandidate()
  private readonly timings: number[] = []

  constructor() {
    const value = this.candidate as unknown as { coldConfirmed?: boolean; preciseReturn?: boolean; returnAbsent?: boolean; removedPower?: number }
    if (typeof value.coldConfirmed !== 'boolean' || typeof value.preciseReturn !== 'boolean'
      || typeof value.returnAbsent !== 'boolean' || typeof value.removedPower !== 'number') {
      throw new Error('BLOCKED: policy candidate must expose coldConfirmed/preciseReturn/returnAbsent/removedPower telemetry')
    }
  }

  process(reference: Float32Array, incoming: Float32Array, output: Float32Array): void {
    const started = performance.now()
    this.candidate.process(reference, incoming, output)
    const elapsed = performance.now() - started
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Policy AEC timer failed')
    this.timings.push(elapsed)
  }

  reset(): void { this.candidate.reset(); this.timings.length = 0 }
  get state(): string { return this.candidate.state }
  get delaySamples(): number | null { return this.candidate.delaySamples ?? null }
  get updates(): number { return this.candidate.updates ?? 0 }
  get coldConfirmed(): boolean { return Boolean((this.candidate as unknown as { coldConfirmed?: boolean }).coldConfirmed) }
  get preciseReturn(): boolean { return Boolean((this.candidate as unknown as { preciseReturn?: boolean }).preciseReturn) }
  get returnAbsent(): boolean { return Boolean((this.candidate as unknown as { returnAbsent?: boolean }).returnAbsent) }
  get removedPower(): number { const value = (this.candidate as unknown as { removedPower?: number }).removedPower; return Number.isFinite(value) ? Number(value) : 0 }
  get timingStats(): { p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; maxMs: number | null; blocks: number } {
    const sorted = this.timings.slice().sort((a, b) => a - b)
    const at = fraction => sorted.length ? sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] : null
    return { p50Ms: at(.5), p95Ms: at(.95), p99Ms: at(.99), maxMs: sorted.at(-1) ?? null, blocks: sorted.length }
  }
}
