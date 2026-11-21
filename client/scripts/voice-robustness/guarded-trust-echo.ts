import { Fft } from '../../src/lib/audio/gtcrnDsp'
import { ReferenceEvidence } from './reference-evidence'
import { ReturnPresence } from './return-presence'

// Research successor: validate delay moves, distinguish coherent path error
// from independent speech, and release an established return when it vanishes.
const HOP = 480, FFT_SIZE = 1024, PARTS = 12, HISTORY = 131072
export class LinearReturnEcho {
  constructor(private readonly options: { disablePresence?: boolean; disableGrowth?: boolean; disableDelayValidation?: boolean; disableCoherentLearning?: boolean; legacyLearning?: boolean; guardTrust?: boolean } = {}) {}
  readonly prediction = new Float32Array(HOP)
  private readonly fft = new Fft(FFT_SIZE)
  private readonly evidence = new ReferenceEvidence()
  private readonly residualEvidence = new ReferenceEvidence()
  private readonly presence = new ReturnPresence()
  private readonly residualBlock = new Float32Array(HOP)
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
  private residualFloor = .25
  private readonly calibration = new Float64Array(64)
  private calibrationCount = 0
  private pendingDelay: number | null = null
  private pendingCount = 0
  rejectedDelayMoves = 0
  absenceBlocks = 0
  coherentUpdates = 0
  growthFreezes = 0
  guardedTrustBlocks = 0
  delaySamples: number | null = null
  updates = 0
  state = 'active'
  get reliableReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.04 }
  get returnAbsent(): boolean { return this.reliableReturn&&this.presence.absent }
  get preciseReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.0001 }

  private at(buffer: Float32Array, sample: number): number {
    return sample < 0 || sample < this.total - HISTORY ? 0 : buffer[sample % HISTORY]
  }

  private clearFilter(): void {
    for (const a of [...this.filtersRe, ...this.filtersIm, ...this.inputsRe, ...this.inputsIm]) a.fill(0)
    this.previous.fill(0); this.updates = 0
    this.cross = this.predictedPower = 0; this.trust = 1
    this.residualFloor = .25
    this.calibration.fill(0); this.calibrationCount = 0
    this.residualEvidence.reset(); this.presence.reset()
  }

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0); this.evidence.reset()
    this.clearFilter(); this.delaySamples = null; this.total = this.cursor = this.frames = this.growthFreezes = 0; this.state = 'active'
    this.guardedTrustBlocks = 0
    this.prediction.fill(0)
    this.pendingDelay = null; this.pendingCount = this.rejectedDelayMoves = this.absenceBlocks = this.coherentUpdates = 0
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
    if (best <= .65) return null
    const candidate = Math.max(0, delay - 16)
    if (!this.options.disableDelayValidation && this.residualFloor < .0001 && this.delaySamples !== null && Math.abs(candidate - this.delaySamples) > 24) {
      // A voiced near-end segment can move the best raw correlation by a pitch
      // fraction. Both disjoint halves must favor the new delay over the old.
      const incumbent = this.delaySamples + this.initialTap
      for (const [start,end] of [[this.total - 4096,this.total - 2048],[this.total - 2048,this.total]]) {
        let xyOld = 0, xxOld = 0, xyNew = 0, xxNew = 0, yy = 0
        for (let at = start; at < end; at += 2) {
          const old = this.at(this.reference,at - incumbent), next = this.at(this.reference,at - delay), y = this.at(this.incoming,at)
          xyOld += old*y; xxOld += old*old; xyNew += next*y; xxNew += next*next; yy += y*y
        }
        const oldScore = Math.abs(xyOld)/Math.max(Math.sqrt(xxOld*yy),1e-20), newScore = Math.abs(xyNew)/Math.max(Math.sqrt(xxNew*yy),1e-20)
        if (newScore < oldScore + .03) { this.pendingDelay = null; this.pendingCount = 0; this.rejectedDelayMoves++; return null }
      }
      this.pendingCount = this.pendingDelay !== null && Math.abs(candidate - this.pendingDelay) <= 4 ? this.pendingCount + 1 : 1
      this.pendingDelay = candidate
      if (this.pendingCount < 2) { this.rejectedDelayMoves++; return null }
    }
    this.pendingDelay = null; this.pendingCount = 0
    this.initialTap = Math.min(16,delay)
    return candidate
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
        // The raw history already contains the preceding aligned block. Zero
        // padding it would create a fictitious error at the first update.
        for (let i = 0; i < HOP; i++) this.previous[i] = this.at(this.reference, this.total - HOP * 2 + i - this.delaySamples)
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { this.prediction.fill(0); output.set(incoming); return }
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
      this.residualBlock[i] = this.errorRe[HOP + i]
      inputPower += incoming[i] * incoming[i]
      residualPower += this.errorRe[HOP + i] ** 2
      output[i] = estimate
      this.prediction[i] = estimate
    }
    const trustResidualPower = Math.max(0,inputPower-2*this.trust*cross+this.trust*this.trust*predicted)
    const trustRatio = trustResidualPower / Math.max(inputPower,1e-20)
    const currentAgreement = cross / Math.max(predicted,1e-20)
    const residualCorrelation = Math.abs(cross-this.trust*predicted) / Math.max(Math.sqrt(trustResidualPower*predicted),1e-20)
    const holdTrust = !!this.options.guardTrust && this.preciseReturn && supported
      && trustRatio > Math.max(.0001,this.residualFloor*4)
      && currentAgreement > .65 && currentAgreement < 1.35 && residualCorrelation < .5
    // Absence evidence only has meaning for a previously learned predictor.
    // An unlearned codec/phase mismatch must not be labeled a missing echo.
    if(!this.reliableReturn)this.presence.reset()
    const absent = this.options.disablePresence||!this.reliableReturn ? false : this.presence.update(cross,predicted,inputPower)
    if (absent) this.absenceBlocks++
    if(!holdTrust||absent){this.cross += .025*(cross-this.cross);this.predictedPower += .025*(predicted-this.predictedPower)}
    else this.guardedTrustBlocks++
    const oldTrust = this.trust
    if (this.predictedPower > 1e-12 && (!holdTrust || absent)) {
      const target = absent ? 0 : Math.max(0, Math.min(1.25, this.cross / this.predictedPower))
      this.trust += (absent ? .5 : .04) * (target - this.trust)
    }
    for (let i = 0; i < HOP; i++) {
      const gain=Math.abs(this.trust-oldTrust)>.1?oldTrust+(this.trust-oldTrust)*(i+1)/HOP:this.trust
      output[i] = incoming[i] - output[i] * gain
    }
    if (!output.every(Number.isFinite) || output.some(x => Math.abs(x) > 2)) {
      this.state = 'failed'; output.set(incoming); return
    }
    // Use only echo-dominated observations for learning. The established linear
    // path remains available while an independent speaker talks over the echo.
    // The 256ms matcher necessarily reacts late to a new speaker. A local
    // residual check freezes adaptation on the very first double-talk block.
    const ratio = residualPower / Math.max(inputPower, 1e-20)
    const residualSupported = this.residualEvidence.update(reference,this.residualBlock)
    const coherentResidual = residualSupported && this.residualEvidence.correlation > .85
    const growth = !this.options.disableGrowth && ratio > Math.max(.0001, this.residualFloor * 4)
    if (growth && supported) this.growthFreezes++
    // Calibrate across multiple phonetic blocks. A per-block minimum mistakes a
    // well-predicted vowel for a fully learned broadband room response.
    if(this.options.legacyLearning&&inputPower>1e-12)this.residualFloor=Math.max(1e-8,Math.min(this.residualFloor*1.002+1e-8,.9*this.residualFloor+.1*ratio))
    else if (!this.options.legacyLearning && inputPower > 1e-12 && predicted > 1e-12) {
      this.calibration[this.calibrationCount++] = Math.min(1,ratio)
      if (this.calibrationCount === this.calibration.length) {
        this.calibration.sort()
        this.residualFloor = Math.max(1e-8,Math.min(this.residualFloor,this.calibration[Math.floor(.9 * (this.calibration.length - 1))]))
        this.calibrationCount = 0
      }
    }
    // Before convergence allow the colored linear path to be learned. Once its
    // error falls, the growth test becomes stricter than the original 4% cap.
    const learningLimit = this.options.legacyLearning ? Math.min(.25,Math.max(.04,this.residualFloor*4)) : coherentResidual && !this.options.disableCoherentLearning ? .25 : .04
    if (supported && this.evidence.correlation > .9 && residualPower < learningLimit * inputPower && !growth && !absent) {
      if (ratio >= .04) this.coherentUpdates++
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
    if (incoming.every(v => v === 0)) output.fill(0)
  }
}
