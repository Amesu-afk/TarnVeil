import { Fft } from '../../src/lib/audio/gtcrnDsp'
import { ReferenceEvidence } from './reference-evidence'

// Experimental partitioned frequency-domain NLMS. It predicts only the return
// of the known reference and subtracts it from the unfiltered incoming signal.
// Adaptation requires strong waveform evidence; double-talk freezes the path.
const HOP = 480, FFT_SIZE = 1024, PARTS = 12, HISTORY = 131072
export class LinearReturnEcho {
  private readonly fft = new Fft(FFT_SIZE)
  private readonly evidence = new ReferenceEvidence()
  private readonly reference = new Float32Array(HISTORY)
  private readonly incoming = new Float32Array(HISTORY)
  private readonly filtersRe = Array.from({length: PARTS}, () => new Float32Array(FFT_SIZE))
  private readonly filtersIm = Array.from({length: PARTS}, () => new Float32Array(FFT_SIZE))
  private readonly inputsRe = Array.from({length: PARTS}, () => new Float32Array(FFT_SIZE))
  private readonly inputsIm = Array.from({length: PARTS}, () => new Float32Array(FFT_SIZE))
  private readonly previous = new Float32Array(HOP)
  private readonly re = new Float32Array(FFT_SIZE)
  private readonly im = new Float32Array(FFT_SIZE)
  private readonly errorRe = new Float32Array(FFT_SIZE)
  private readonly errorIm = new Float32Array(FFT_SIZE)
  private readonly gradientRe = new Float32Array(FFT_SIZE)
  private readonly gradientIm = new Float32Array(FFT_SIZE)
  private readonly power = new Float32Array(FFT_SIZE)
  private total = 0
  private cursor = 0
  private frames = 0
  private cross = 0
  private predictedPower = 0
  private trust = 1
  private initialGain = 0
  private initialTap = 16
  private learningErrorLimit = .04
  bootstrapFits = 0
  delaySamples: number | null = null
  updates = 0
  state = 'active'

  private at(buffer: Float32Array, sample: number): number {
    return sample < 0 || sample < this.total - HISTORY ? 0 : buffer[sample % HISTORY]
  }

  private clearFilter(): void {
    for (const a of [...this.filtersRe, ...this.filtersIm, ...this.inputsRe, ...this.inputsIm]) a.fill(0)
    this.previous.fill(0); this.updates = 0
    this.cross = this.predictedPower = 0; this.trust = 1
    this.learningErrorLimit = .04
  }

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0); this.evidence.reset()
    this.clearFilter(); this.delaySamples = null; this.total = this.cursor = this.frames = this.bootstrapFits = 0; this.state = 'active'
  }

  private bootstrapColoration(): void {
    if (this.delaySamples === null) return
    const taps = 48, matrix = Array.from({length:taps}, () => new Float64Array(taps + 1)), values = new Float64Array(taps)
    // Fit an ordinary linear echo path, not a speaker. The newest 1024 samples
    // are reserved for validation and never used for solving the coefficients.
    for (let at = this.total - 6144; at < this.total - 1024; at += 4) {
      const y = this.at(this.incoming, at)
      for (let i = 0; i < taps; i++) values[i] = this.at(this.reference, at - this.delaySamples - i)
      for (let i = 0; i < taps; i++) {
        for (let j = 0; j <= i; j++) matrix[i][j] += values[i] * values[j]
        matrix[i][taps] += values[i] * y
      }
    }
    let trace = 0
    for (let i = 0; i < taps; i++) {
      trace += matrix[i][i]
      for (let j = 0; j < i; j++) matrix[j][i] = matrix[i][j]
    }
    if (trace < 1e-12) return
    for (let i = 0; i < taps; i++) matrix[i][i] += trace / taps * .001
    for (let col = 0; col < taps; col++) {
      let pivot = col
      for (let row = col + 1; row < taps; row++) if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) pivot = row
      const swap = matrix[col]; matrix[col] = matrix[pivot]; matrix[pivot] = swap
      const diagonal = matrix[col][col]
      if (Math.abs(diagonal) < 1e-15) return
      for (let j = col; j <= taps; j++) matrix[col][j] /= diagonal
      for (let row = 0; row < taps; row++) {
        if (row === col) continue
        const factor = matrix[row][col]
        for (let j = col; j <= taps; j++) matrix[row][j] -= factor * matrix[col][j]
      }
    }
    const weights = Float64Array.from(matrix, row => row[taps])
    if (!weights.every(Number.isFinite) || weights.reduce((s,x) => s+x*x,0) > 2.25) return
    let trial = 0, original = 0, target = 0
    for (let at = this.total - 1024; at < this.total; at++) {
      let predicted = 0
      for (let i = 0; i < taps; i++) predicted += weights[i] * this.at(this.reference, at - this.delaySamples - i)
      const y = this.at(this.incoming, at)
      trial += (y - predicted) ** 2
      original += (y - this.initialGain * this.at(this.reference, at - this.delaySamples - this.initialTap)) ** 2
      target += y * y
    }
    // A codec leaves a residual even during verified echo-only observations.
    // Measure that floor in held-back past audio, rather than interpreting all
    // of it as a newly arriving speaker. Keep a bounded upper limit.
    this.learningErrorLimit = Math.max(.04, Math.min(.25, original / Math.max(target,1e-20) * 1.5 + .01))
    if (trial >= original * .9 || trial >= target * .2) return
    this.filtersRe[0].fill(0); this.filtersIm[0].fill(0)
    this.filtersRe[0].set(weights)
    this.fft.transform(this.filtersRe[0], this.filtersIm[0]); this.bootstrapFits++
    this.learningErrorLimit = Math.max(.04, Math.min(.25, trial / Math.max(target,1e-20) * 1.5 + .01))
  }

  private refineDelay(): number | null {
    if (this.evidence.delayMs === null) return null
    const coarse = Math.round(this.evidence.delayMs * 48)
    let best = 0, delay = coarse
    const from = this.total - 4096
    for (let d = Math.max(0, coarse - 48); d <= coarse + 48; d++) {
      let xy = 0, xx = 0, yy = 0
      for (let at = from; at < this.total; at += 2) {
        const x = this.at(this.reference, at - d), y = this.at(this.incoming, at)
        xy += x * y; xx += x * x; yy += y * y
      }
      const score = Math.abs(xy) / Math.max(Math.sqrt(xx * yy), 1e-20)
      if (score > best) { best = score; delay = d; this.initialGain = xy / Math.max(xx, 1e-20) }
    }
    // Leave a small causal FIR headroom for coloration around the main peak.
    this.initialTap = Math.min(16, delay)
    return best > .65 ? Math.max(0, delay - 16) : null
  }

  process(reference: Float32Array, incoming: Float32Array, output: Float32Array): void {
    if ([reference, incoming, output].some(x => x.length !== HOP)) throw Error('Expected 48kHz 10ms blocks')
    if (!reference.every(Number.isFinite) || !incoming.every(Number.isFinite)) throw Error('Invalid audio input')
    for (let i = 0; i < HOP; i++, this.total++) {
      this.reference[this.total % HISTORY] = reference[i]
      this.incoming[this.total % HISTORY] = incoming[i]
    }
    const supported = this.evidence.update(reference, incoming)
    this.frames++
    if (supported && this.frames % 10 === 0) {
      const candidate = this.refineDelay()
      if (candidate !== null && (this.delaySamples === null || Math.abs(candidate - this.delaySamples) > 24)) {
        this.clearFilter(); this.delaySamples = candidate
        // Start from the measured main return, rather than waiting for a long
        // speech-correlated adaptive filter to discover a single delayed copy.
        this.filtersRe[0][this.initialTap] = Math.max(-1.5, Math.min(1.5, this.initialGain))
        this.fft.transform(this.filtersRe[0], this.filtersIm[0])
        this.bootstrapColoration()
        // The raw history already contains the preceding aligned block. Zero
        // padding it would create a fictitious error at the first update.
        for (let i = 0; i < HOP; i++) this.previous[i] = this.at(this.reference, this.total - HOP * 2 + i - this.delaySamples)
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { output.set(incoming); return }
    const xr = this.inputsRe[this.cursor], xi = this.inputsIm[this.cursor]
    xr.fill(0); xi.fill(0); xr.set(this.previous)
    for (let i = 0; i < HOP; i++) xr[HOP + i] = this.at(this.reference, this.total - HOP + i - this.delaySamples)
    this.previous.set(xr.subarray(HOP, HOP * 2))
    this.fft.transform(xr, xi)
    this.re.fill(0); this.im.fill(0); this.power.fill(1e-8)
    for (let p = 0; p < PARTS; p++) {
      const n = (this.cursor - p + PARTS) % PARTS
      const ar = this.inputsRe[n], ai = this.inputsIm[n], hr = this.filtersRe[p], hi = this.filtersIm[p]
      for (let k = 0; k < FFT_SIZE; k++) {
        this.re[k] += ar[k] * hr[k] - ai[k] * hi[k]
        this.im[k] += ar[k] * hi[k] + ai[k] * hr[k]
        this.power[k] += ar[k] * ar[k] + ai[k] * ai[k]
      }
    }
    this.fft.transform(this.re, this.im, true)
    let cross = 0, predicted = 0, inputPower = 0, residualPower = 0
    this.errorRe.fill(0); this.errorIm.fill(0)
    for (let i = 0; i < HOP; i++) {
      const estimate = this.re[HOP + i] / FFT_SIZE
      cross += estimate * incoming[i]; predicted += estimate * estimate
      this.errorRe[HOP + i] = incoming[i] - estimate
      inputPower += incoming[i] * incoming[i]
      residualPower += this.errorRe[HOP + i] ** 2
      output[i] = estimate
    }
    this.cross += .025 * (cross - this.cross)
    this.predictedPower += .025 * (predicted - this.predictedPower)
    if (this.predictedPower > 1e-12) {
      const projection = this.cross / this.predictedPower
      const target = !supported && projection < .35 ? 0 : Math.max(0, Math.min(1.25, projection))
      this.trust += .04 * (target - this.trust)
    }
    for (let i = 0; i < HOP; i++) output[i] = incoming[i] - output[i] * this.trust
    if (!output.every(Number.isFinite) || output.some(x => Math.abs(x) > 2)) {
      this.state = 'failed'; output.set(incoming); return
    }
    // Use only echo-dominated observations for learning. The established linear
    // path remains available while an independent speaker talks over the echo.
    // The 256ms matcher necessarily reacts late to a new speaker. A local
    // residual check freezes adaptation on the very first double-talk block.
    if (supported && this.evidence.correlation > .9 && residualPower < this.learningErrorLimit * inputPower) {
      this.fft.transform(this.errorRe, this.errorIm)
      for (let p = 0; p < PARTS; p++) {
        const n = (this.cursor - p + PARTS) % PARTS
        const ar = this.inputsRe[n], ai = this.inputsIm[n]
        for (let k = 0; k < FFT_SIZE; k++) {
          const mu = .65 / this.power[k]
          this.gradientRe[k] = mu * (ar[k] * this.errorRe[k] + ai[k] * this.errorIm[k])
          this.gradientIm[k] = mu * (ar[k] * this.errorIm[k] - ai[k] * this.errorRe[k])
        }
        this.fft.transform(this.gradientRe, this.gradientIm, true)
        for (let k = 0; k < FFT_SIZE; k++) {
          this.gradientRe[k] = k < HOP ? this.gradientRe[k] / FFT_SIZE : 0
          this.gradientIm[k] = 0
        }
        this.fft.transform(this.gradientRe, this.gradientIm)
        for (let k = 0; k < FFT_SIZE; k++) {
          this.filtersRe[p][k] += this.gradientRe[k]
          this.filtersIm[p][k] += this.gradientIm[k]
        }
      }
      this.updates++
    }
    this.cursor = (this.cursor + 1) % PARTS
  }
}
