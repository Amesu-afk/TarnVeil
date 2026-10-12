// Candidate profiles remain opt-in until complete call acceptance passes.
// Bounded profile accepted on stored physical takes; faint keyboard remains.
import { Fft } from './gtcrnDsp'

const BINS = 257, FRAME = 512, LENGTH = 2 * BINS * 2
const clip = (x: number) => Math.min(1, Math.max(0, x))
export type SmartNetQuietProtectionProfile = 'protect12-v1' | 'protect12-bounded-v1'

export class SmartNetQuietProtection {
  private readonly fft = new Fft(FRAME)
  private readonly re = new Float32Array(FRAME)
  private readonly im = new Float32Array(FRAME)
  private readonly history = new Float64Array(400)
  private readonly sorted = new Float64Array(400)
  private readonly taper = Float64Array.from({ length: BINS }, (_, b) => {
    const hz = b * 48000 / FRAME
    return Math.min(clip((hz - 200) / 200), clip((8000 - hz) / 2000))
  })
  private readonly bounded: boolean
  private readonly magnitudeHistory = new Float32Array(6 * BINS)
  private readonly currentMagnitude = new Float32Array(BINS)
  private magnitudeCursor = 0
  private cursor = 0
  private count = 0
  private subframes = 0
  private sustain = 0
  private hold = 0

  constructor(profile: SmartNetQuietProtectionProfile = 'protect12-v1') {
    this.bounded = profile === 'protect12-bounded-v1'
  }

  private saveMagnitude(): void {
    this.magnitudeHistory.set(this.currentMagnitude, this.magnitudeCursor * BINS)
    this.magnitudeCursor = (this.magnitudeCursor + 1) % 6
  }

  reset(): void {
    this.history.fill(0)
    this.sorted.fill(0)
    this.cursor = this.count = this.subframes = this.hold = 0
    this.sustain = 0
    this.magnitudeHistory.fill(0)
    this.currentMagnitude.fill(0)
    this.magnitudeCursor = 0
  }

  apply(input: Float32Array, output: Float32Array): void {
    if (input.length !== LENGTH || output.length !== LENGTH) throw Error('SmartNet quiet spectrum shape')
    for (let sub = 0; sub < 2; sub++) {
      const base = sub * BINS * 2
      let band = 0, total = 0
      for (let bin = 0; bin < BINS; bin++) {
        const at = base + bin * 2, xr = input[at], xi = input[at + 1]
        const magnitude = Math.fround(Math.hypot(xr, xi))
        if (this.bounded) this.currentMagnitude[bin] = magnitude
        const power = Math.fround(magnitude ** 2)
        if (bin >= 4 && bin <= 64) band += power
        total += power * (bin === 0 || bin === 256 ? 1 : 2)
        this.re[bin] = xr; this.im[bin] = xi
        if (bin > 0 && bin < 256) { this.re[FRAME - bin] = xr; this.im[FRAME - bin] = -xi }
      }
      const energy = Math.fround(band / 61)
      this.history[this.cursor] = energy
      this.cursor = (this.cursor + 1) % 400
      this.count = Math.min(400, this.count + 1)
      let n = 0
      for (let i = 0; i < this.count; i++) if (this.history[i] > 1e-12) this.sorted[n++] = this.history[i]
      const history = this.sorted.subarray(0, n)
      history.sort()
      const quantileAt = .2 * Math.max(0, n - 1), low = Math.floor(quantileAt), high = Math.ceil(quantileAt)
      const noise = Math.max(1e-6, n ? history[low] + (history[high] - history[low]) * (quantileAt - low) : energy)
      const snr = 10 * Math.log10(Math.max(energy, 1e-20) / noise)
      this.fft.transform(this.re, this.im, true)
      let ss = 0, peak = 0, slew = 0, previous = 0
      for (let i = 0; i < FRAME; i++) {
        const v = this.re[i] / FRAME
        ss += v * v; peak = Math.max(peak, Math.abs(v))
        if (i) slew = Math.max(slew, Math.abs(v - previous))
        previous = v
      }
      const crest = peak / Math.max(Math.sqrt(ss / FRAME), 1e-12)
      const impulse = crest > (this.bounded ? 5 : 6) && slew / Math.max(peak, 1e-12) > .3
      this.hold = impulse ? 2 : Math.max(0, this.hold - 1)
      const evidence = n >= 24 && this.hold === 0 ? clip((snr - 8) / 6) : 0
      this.sustain += (evidence > this.sustain ? .25 : .4) * (evidence - this.sustain)
      const persistent = clip((this.sustain - .35) / .35)
      const rawDb = 20 * Math.log10(Math.max(Math.sqrt(total / (FRAME * 180)), 1e-12))
      const quiet = clip((-32 - rawDb) / 6)
      const amount = this.subframes >= 24 && this.hold === 0 ? persistent * quiet : 0
      this.subframes++
      if (!amount) {
        if (this.bounded) this.saveMagnitude()
        continue
      }
      for (let bin = 0; bin < BINS; bin++) {
        let desired = 10 ** (-12 / 20) * amount * this.taper[bin]
        if (this.bounded && desired) {
          // q20 of six past magnitudes is their second smallest value.
          // Read before updating the ring, without a future-frame buffer.
          let smallest = Infinity, second = Infinity
          for (let i = 0; i < 6; i++) {
            const v = this.magnitudeHistory[i * BINS + bin]
            if (v < smallest) { second = smallest; smallest = v }
            else if (v < second) second = v
          }
          const magnitude = this.currentMagnitude[bin]
          desired *= magnitude > 1e-12 ? Math.min(1, second / magnitude) : 0
        }
        if (!desired) continue
        const at = base + bin * 2, xr = input[at], xi = input[at + 1], p = xr * xr + xi * xi
        if (p <= 1e-24) continue
        const yr = output[at], yi = output[at + 1]
        const inPhase = Math.fround((yr * xr + yi * xi) / p)
        if (inPhase >= desired) continue
        const quadrature = Math.fround((yi * xr - yr * xi) / p)
        output[at] = desired * xr - quadrature * xi
        output[at + 1] = desired * xi + quadrature * xr
      }
      if (this.bounded) this.saveMagnitude()
    }
  }
}
