import { Fft } from '../../src/lib/audio/gtcrnDsp'
import { ReferenceEvidence } from './reference-evidence'

// Research fork of frozen v3: fractional short-window timing tracking after
// independent waveform acquisition. No speaker enrollment or supplied delays.
const HOP = 480, FFT_SIZE = 1024, PARTS = 12, HISTORY = 131072
export class TrackingReturnEcho {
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
  timingUpdates = 0
  timingCorrelation = 0
  delaySamples: number | null = null
  updates = 0
  state = 'active'

  private at(buffer: Float32Array, sample: number): number {
    return sample < 0 || sample < this.total - HISTORY ? 0 : buffer[sample % HISTORY]
  }

  private referenceAt(sample: number): number {
    const left = Math.floor(sample), fraction = sample - left
    return this.at(this.reference, left) * (1 - fraction) + this.at(this.reference, left + 1) * fraction
  }

  private clearFilter(): void {
    for (const a of [...this.filtersRe, ...this.filtersIm, ...this.inputsRe, ...this.inputsIm]) a.fill(0)
    this.previous.fill(0); this.updates = 0
    this.cross = this.predictedPower = 0; this.trust = 1
  }

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0); this.evidence.reset()
    this.clearFilter(); this.delaySamples = null; this.total = this.cursor = this.frames = this.timingUpdates = 0; this.timingCorrelation = 0; this.state = 'active'
  }

  private refineDelay(): number | null {
    if (this.evidence.delayMs === null) return null
    const acquiring = this.delaySamples === null || this.frames % 10 === 0
    const coarse = acquiring ? Math.round(this.evidence.delayMs * 48) : Math.round(this.delaySamples! + this.initialTap)
    let best = 0, delay = coarse
    const from = this.total - 960, first = Math.max(0, coarse - 96), last = coarse + 96
    const scores = new Float64Array(last - first + 1)
    for (let d = first; d <= last; d++) {
      let xy = 0, xx = 0, yy = 0
      for (let at = from; at < this.total; at++) {
        const x = this.at(this.reference, at - d), y = this.at(this.incoming, at)
        xy += x * y; xx += x * x; yy += y * y
      }
      const score = Math.abs(xy) / Math.max(Math.sqrt(xx * yy), 1e-20)
      scores[d - first] = score
      if (score > best) { best = score; delay = d; this.initialGain = xy / Math.max(xx, 1e-20) }
    }
    this.timingCorrelation = best
    if (best < .85) return null
    // A parabolic correlation peak gives sub-sample timing. Only past samples
    // are read, and movement is inferred from audio rather than corpus labels.
    const index = delay - first
    if (index > 0 && index < scores.length - 1) {
      const left = scores[index - 1], middle = scores[index], right = scores[index + 1]
      const curvature = left - 2 * middle + right
      if (curvature < -1e-10) delay += Math.max(-.5, Math.min(.5, .5 * (left - right) / curvature))
    }
    this.initialTap = delay < 16 ? 0 : 16
    return Math.max(0, delay - this.initialTap)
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
    if (supported) {
      const candidate = this.refineDelay()
      if (candidate !== null && (this.delaySamples === null || Math.abs(candidate - this.delaySamples) > .1)) {
        const restart = this.delaySamples === null || Math.abs(candidate - this.delaySamples) > 240
        this.delaySamples = candidate; this.timingUpdates++
        if (restart) {
        this.clearFilter()
        // Start from the measured main return, rather than waiting for a long
        // speech-correlated adaptive filter to discover a single delayed copy.
        this.filtersRe[0][this.initialTap] = Math.max(-1.5, Math.min(1.5, this.initialGain))
        this.fft.transform(this.filtersRe[0], this.filtersIm[0])
        // The raw history already contains the preceding aligned block. Zero
        // padding it would create a fictitious error at the first update.
        for (let i = 0; i < HOP; i++) this.previous[i] = this.referenceAt(this.total - HOP * 2 + i - this.delaySamples)
        }
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { output.set(incoming); return }
    const xr = this.inputsRe[this.cursor], xi = this.inputsIm[this.cursor]
    xr.fill(0); xi.fill(0); xr.set(this.previous)
    for (let i = 0; i < HOP; i++) xr[HOP + i] = this.referenceAt(this.total - HOP + i - this.delaySamples)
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
      const target = Math.max(0, Math.min(1.25, this.cross / this.predictedPower))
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
    const directLearning = supported && this.evidence.correlation > .9 && residualPower < .04 * inputPower
    // Experimental codec branch: a short waveform match is required on this
    // block as well as the long acquisition window. Adapt much more slowly than
    // the exact-linear branch. Voice/codec regressions must decide acceptance.
    const codedLearning = supported && this.evidence.correlation > .9 && this.timingCorrelation > .9 && residualPower < .25 * inputPower
    if (directLearning || codedLearning) {
      this.fft.transform(this.errorRe, this.errorIm)
      for (let p = 0; p < PARTS; p++) {
        const n = (this.cursor - p + PARTS) % PARTS
        const ar = this.inputsRe[n], ai = this.inputsIm[n]
        for (let k = 0; k < FFT_SIZE; k++) {
          const mu = (directLearning ? .65 : .08) / this.power[k]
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
    if (incoming.every(v => v === 0)) output.fill(0)
  }
}
