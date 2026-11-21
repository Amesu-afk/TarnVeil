import { LinearReturnEcho } from './linear-return-echo'

// Experimental safeguard: subtraction must never add energy to a 10ms block.
// This is a mathematical bound, not a voice-preservation or perceptual claim.
export class EnergyBoundedReturnEcho {
  private readonly core = new LinearReturnEcho()
  boundedBlocks = 0
  get state(): string { return this.core.state }
  get delaySamples(): number | null { return this.core.delaySamples }
  get updates(): number { return this.core.updates }
  reset(): void { this.core.reset(); this.boundedBlocks = 0 }

  process(reference: Float32Array, incoming: Float32Array, output: Float32Array): void {
    this.core.process(reference, incoming, output)
    if (EnergyBoundedReturnEcho.boundSubtraction(incoming, output)) this.boundedBlocks++
  }

  static boundSubtraction(incoming: Float32Array, output: Float32Array): boolean {
    if (incoming.length !== output.length) throw Error('Mismatched audio blocks')
    let before = 0, after = 0, cross = 0, predicted = 0
    for (let i = 0; i < incoming.length; i++) {
      const x = incoming[i], y = output[i], estimate = x - y
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('Invalid subtraction')
      before += x * x; after += y * y
      cross += x * estimate; predicted += estimate * estimate
    }
    if (after <= before) return false
    // Pick the energy-minimizing nonnegative amount of the existing estimate.
    // No gain of the original incoming voice, mask, or new reference is added.
    const gain = predicted > 0 ? Math.max(0, Math.min(1, cross / predicted)) : 0
    for (let i = 0; i < incoming.length; i++) output[i] = incoming[i] - gain * (incoming[i] - output[i])
    return true
  }
}
