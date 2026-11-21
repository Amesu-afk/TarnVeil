import { LinearReturnEcho } from './linear-return-echo'

// A muted/zero-filled remote block must not play an old predicted echo.
// Exact zero is intentional: no threshold may classify quiet speech as silence.
export class SilenceSafeReturnEcho {
  private readonly core = new LinearReturnEcho()
  silentBlocks = 0
  get state(): string { return this.core.state }
  get delaySamples(): number | null { return this.core.delaySamples }
  get updates(): number { return this.core.updates }
  reset(): void { this.core.reset(); this.silentBlocks = 0 }

  process(reference: Float32Array, incoming: Float32Array, output: Float32Array): void {
    // Keep histories and clocks advancing even when the remote track is silent.
    this.core.process(reference, incoming, output)
    if (incoming.every(v => v === 0)) { output.fill(0); this.silentBlocks++ }
  }
}
