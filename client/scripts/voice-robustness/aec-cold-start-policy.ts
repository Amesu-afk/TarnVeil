import { Fft } from './aecFft'

export const AEC_V2_COLD_START_FRAMES = 300
export const AEC_V2_COLD_HIGH_CORRELATION = .90
export const AEC_V2_COLD_LOW_CORRELATION = .85
export const AEC_V2_COLD_HIGH_ACCEPTED = 1
export const AEC_V2_COLD_LOW_ACCEPTED = 2
export const AEC_V2_NORMAL_CORRELATION = .72
export const AEC_V2_NORMAL_ACCEPTED = 4
export const AEC_V2_COLD_LOCK_GOOD_BLOCKS = 20
export const AEC_V2_COLD_LOCK_HARD_CAP_BLOCKS = 1000
export const AEC_V2_DELAY_MOVE_CORRELATION = .90

export type ColdStartAcquisition = 'normal' | 'cold' | null

/**
 * Reference-only cold-start policy. The normal .72/accepted>=4 path is kept
 * intact; the relaxed path is visible only before the first delay is acquired
 * and only after the declared three-second cold-start boundary.
 */
export class ColdStartPolicy {
  private locked = false
  private confirmed = false
  private lockBlocks = 0
  private goodBlocks = 0
  private hardCapUnlocks = 0
  private acquisitions = 0

  get coldLocked(): boolean { return this.locked }
  get coldConfirmed(): boolean { return this.confirmed }
  get coldLockBlocks(): number { return this.lockBlocks }
  get coldGoodBlocks(): number { return this.goodBlocks }
  get coldHardCapUnlocks(): number { return this.hardCapUnlocks }
  get coldAcquisitions(): number { return this.acquisitions }

  classify(frames: number, delaySamples: number | null, correlation: number,
    accepted: number, normalSupported: boolean): ColdStartAcquisition {
    if (delaySamples !== null || this.locked) return normalSupported ? 'normal' : null
    if (frames >= AEC_V2_COLD_START_FRAMES
      && ((correlation >= AEC_V2_COLD_HIGH_CORRELATION && accepted >= AEC_V2_COLD_HIGH_ACCEPTED)
        || (correlation >= AEC_V2_COLD_LOW_CORRELATION && accepted >= AEC_V2_COLD_LOW_ACCEPTED))) return 'cold'
    return normalSupported ? 'normal' : null
  }

  canMoveDelay(correlation: number): boolean {
    return correlation >= AEC_V2_DELAY_MOVE_CORRELATION
  }

  startColdLock(): void {
    this.locked = true
    this.confirmed = false
    this.lockBlocks = 0
    this.goodBlocks = 0
    this.acquisitions++
  }

  observeLockBlock(supported: boolean, correlation: number): void {
    if (!this.locked) return
    this.lockBlocks++
    this.goodBlocks = supported && correlation >= AEC_V2_COLD_HIGH_CORRELATION ? this.goodBlocks + 1 : 0
    if (this.goodBlocks >= AEC_V2_COLD_LOCK_GOOD_BLOCKS) {
      this.locked = false
      this.confirmed = true
      return
    }
    if (this.lockBlocks >= AEC_V2_COLD_LOCK_HARD_CAP_BLOCKS) {
      this.locked = false
      this.hardCapUnlocks++
    }
  }

  reset(): void {
    this.locked = this.confirmed = false
    this.lockBlocks = this.goodBlocks = this.hardCapUnlocks = this.acquisitions = 0
  }
}

/**
 * Byte-for-byte copy of the accepted ReferenceEvidence state machine with its
 * stable-observation counter exposed for the research-only cold policy. The
 * production/original evidence module is not modified.
 */
export class ColdStartEvidence {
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
  private previousDelay = -1
  accepted = 0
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
    const supported = best >= AEC_V2_NORMAL_CORRELATION
    this.accepted = supported ? (Math.abs(lag - this.previousDelay) <= 60 ? this.accepted + 1 : 1) : 0
    this.previousDelay = lag
    this.active = this.accepted >= AEC_V2_NORMAL_ACCEPTED
    return this.active
  }
}
