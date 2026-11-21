import { Fft } from '../../src/lib/audio/gtcrnDsp'

// Signal matching, not speaker matching. All windows contain only past audio.
// This deliberately declines cancellation during poorly correlated double-talk.
export class ReferenceEvidence {
  private readonly fft = new Fft(4096)
  private readonly reference = new Float32Array(4096)
  private readonly incoming = new Float32Array(4096)
  private readonly xr = new Float32Array(4096)
  private readonly xi = new Float32Array(4096)
  private readonly yr = new Float32Array(4096)
  private readonly yi = new Float32Array(4096)
  private readonly energy = new Float64Array(2913)
  private cursor = 0
  private frames = 0
  private accepted = 0
  private previousDelay = -1
  correlation = 0
  delayMs: number | null = null
  active = false

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0)
    this.cursor = this.frames = this.accepted = 0
    this.previousDelay = -1
    this.correlation = 0; this.delayMs = null; this.active = false
  }

  update(reference: Float32Array, incoming: Float32Array): boolean {
    for (let start = 0; start < 480; start += 24) {
      let x = 0, y = 0
      for (let i = start; i < start + 24; i++) { x += reference[i]; y += incoming[i] }
      this.reference[this.cursor] = x / 24
      this.incoming[this.cursor] = y / 24
      this.cursor = (this.cursor + 1) % 4096
    }
    if (++this.frames % 10 || this.frames < 150) return this.active
    this.xr.fill(0); this.xi.fill(0); this.yr.fill(0); this.yi.fill(0)
    // 256ms capture window; references up to 1.2s older, sampled at 2kHz.
    const window = 512, maximumLag = 2400, history = window + maximumLag
    let power = 0
    this.energy[0] = 0
    for (let i = 0; i < history; i++) {
      const v = this.reference[(this.cursor - history + i + 8192) % 4096]
      this.xr[i] = v
      this.energy[i + 1] = this.energy[i] + v * v
    }
    for (let i = 0; i < window; i++) {
      const v = this.incoming[(this.cursor - window + i + 8192) % 4096]
      this.yr[window - 1 - i] = v
      power += v * v
    }
    if (power < 1e-10) { this.active = false; this.accepted = 0; this.correlation = 0; return false }
    this.fft.transform(this.xr, this.xi); this.fft.transform(this.yr, this.yi)
    for (let i = 0; i < 4096; i++) {
      const re = this.xr[i] * this.yr[i] - this.xi[i] * this.yi[i]
      this.xi[i] = this.xr[i] * this.yi[i] + this.xi[i] * this.yr[i]
      this.xr[i] = re
    }
    this.fft.transform(this.xr, this.xi, true)
    let best = 0, lag = 0
    for (let d = 0; d <= maximumLag; d++) {
      const start = maximumLag - d
      const norm = Math.sqrt(power * (this.energy[start + window] - this.energy[start]))
      const score = norm > 1e-10 ? Math.abs(this.xr[start + window - 1] / 4096) / norm : 0
      if (score > best) { best = score; lag = d }
    }
    this.correlation = best; this.delayMs = lag / 2
    const supported = best >= .72
    this.accepted = supported ? (Math.abs(lag - this.previousDelay) <= 60 ? this.accepted + 1 : 1) : 0
    this.previousDelay = lag
    // Several stable observations prevent a short voiced period shared by
    // unrelated speakers from being treated as a returning waveform.
    this.active = this.accepted >= 4
    return this.active
  }
}
