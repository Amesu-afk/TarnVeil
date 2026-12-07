import { LinearReturnEcho as OriginalPath } from './stable-return-echo'
import { LinearReturnEcho as Core, type EchoPath } from './shared-echo-core'
import { LinearReturnEcho as Selector } from './selected-delay-return'
import { Fft } from './aecFft'
import { ColdStartEvidence, ColdStartPolicy } from './aec-cold-start-policy'
import { ReturnPresence } from './return-presence'

// Research-only AEC v2. The accepted/shared predictor and both selectors keep
// their original implementation; only the candidate delay path gains the
// declared cold-start lock and the .90 delay-move guard.
const HOP = 480, FFT_SIZE = 1024, PARTS = 12, HISTORY = 131072

export interface ColdStartStats {
  locked: boolean
  confirmed: boolean
  lockBlocks: number
  goodBlocks: number
  hardCapUnlocks: number
  acquisitions: number
  delayRevision: number
  adaptationRevision: number
}

export class ColdCandidatePath implements EchoPath {
  readonly prediction = new Float32Array(HOP)
  private readonly fft = new Fft(FFT_SIZE)
  private readonly evidence = new ColdStartEvidence()
  private readonly policy = new ColdStartPolicy()
  private readonly residualEvidence = new ColdStartEvidence()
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
  delaySamples: number | null = null
  updates = 0
  removedPower = 0
  state = 'active'
  delayRevision = 0
  adaptationRevision = 0

  get reliableReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.04 }
  get returnAbsent(): boolean { return this.reliableReturn&&this.presence.absent }
  get preciseReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.0001 }
  get coldLocked(): boolean { return this.policy.coldLocked }
  get coldConfirmed(): boolean { return this.policy.coldConfirmed }
  get currentTrust(): number { return this.trust }
  get coldStats(): ColdStartStats {
    return { locked: this.policy.coldLocked, confirmed: this.policy.coldConfirmed,
      lockBlocks: this.policy.coldLockBlocks, goodBlocks: this.policy.coldGoodBlocks,
      hardCapUnlocks: this.policy.coldHardCapUnlocks, acquisitions: this.policy.coldAcquisitions,
      delayRevision: this.delayRevision, adaptationRevision: this.adaptationRevision }
  }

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
    this.adaptationRevision++
  }

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0); this.evidence.reset()
    this.clearFilter(); this.delaySamples = null; this.total = this.cursor = this.frames = this.growthFreezes = 0; this.state = 'active'
    this.prediction.fill(0)
    this.pendingDelay = null; this.pendingCount = this.rejectedDelayMoves = this.absenceBlocks = this.coherentUpdates = 0
    this.policy.reset(); this.delayRevision = this.adaptationRevision = 0; this.removedPower = 0
  }

  private refineDelay(): number | null {
    // Initial acquisition may use the declared cold thresholds. Every later
    // candidate delay move requires current reference correlation >= .90.
    if (this.delaySamples !== null && !this.policy.canMoveDelay(this.evidence.correlation)) return null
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
    if (this.delaySamples !== null && Math.abs(candidate - this.delaySamples) > 24) {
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
    let frozen = this.policy.coldLocked
    if (!frozen && this.frames % 10 === 0) {
      const acquisition = this.policy.classify(this.frames, this.delaySamples, this.evidence.correlation, this.evidence.accepted, supported)
      if (acquisition !== null) {
        const candidate = this.refineDelay()
        if (candidate !== null && (this.delaySamples === null || Math.abs(candidate - this.delaySamples) > 24)) {
          this.clearFilter(); this.delaySamples = candidate; this.delayRevision++
          this.filtersRe[0][this.initialTap] = Math.max(-1.5, Math.min(1.5, this.initialGain))
          this.fft.transform(this.filtersRe[0], this.filtersIm[0])
          for (let i = 0; i < HOP; i++) this.previous[i] = this.at(this.reference, this.total - HOP * 2 + i - this.delaySamples)
          if (acquisition === 'cold') { this.policy.startColdLock(); frozen = true }
        }
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { this.removedPower = 0; this.prediction.fill(0); output.set(incoming); return }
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
    if(!this.reliableReturn)this.presence.reset()
    const absent = this.presence.update(cross,predicted,inputPower)
    if (absent) this.absenceBlocks++
    const oldTrust = this.trust
    if (!frozen) {
      this.cross += .025 * (cross - this.cross)
      this.predictedPower += .025 * (predicted - this.predictedPower)
      if (this.predictedPower > 1e-12) {
        const target = absent ? 0 : Math.max(0, Math.min(1.25, this.cross / this.predictedPower))
        this.trust += (absent ? .5 : .04) * (target - this.trust)
        this.adaptationRevision++
      }
    }
    let removedPower = 0
    for (let i = 0; i < HOP; i++) {
      const gain=Math.abs(this.trust-oldTrust)>.1?oldTrust+(this.trust-oldTrust)*(i+1)/HOP:this.trust
      const removed = output[i] * gain
      removedPower += removed * removed
      output[i] = incoming[i] - removed
    }
    this.removedPower = removedPower
    if (!output.every(Number.isFinite) || output.some(x => Math.abs(x) > 2)) {
      this.state = 'failed'; this.removedPower = 0; output.set(incoming); return
    }
    const ratio = residualPower / Math.max(inputPower, 1e-20)
    const residualSupported = this.residualEvidence.update(reference,this.residualBlock)
    const coherentResidual = residualSupported && this.residualEvidence.correlation > .85
    const growth = ratio > Math.max(.0001, this.residualFloor * 4)
    if (growth && supported) this.growthFreezes++
    if (!frozen) {
      if (inputPower > 1e-12 && predicted > 1e-12) {
        this.calibration[this.calibrationCount++] = Math.min(1,ratio)
        if (this.calibrationCount === this.calibration.length) {
          this.calibration.sort()
          this.residualFloor = Math.max(1e-8, Math.min(this.residualFloor, this.calibration[Math.floor(.9 * (this.calibration.length - 1))]))
          this.calibrationCount = 0
        }
      }
      const learningLimit = coherentResidual ? .25 : .04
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
        this.updates++; this.adaptationRevision++
      }
    }
    this.cursor = (this.cursor + 1) % PARTS
    if (frozen) this.policy.observeLockBlock(supported, this.evidence.correlation)
    if (incoming.every(v => v === 0)) output.fill(0)
  }
}

class MemoPath implements EchoPath {
  private readonly path=new OriginalPath({legacyLearning:true,disablePresence:true,disableDelayValidation:true})
  private readonly cached=new Float32Array(480)
  private ready=false
  private reference:Float32Array|null=null
  private input:Float32Array|null=null
  get prediction():Float32Array{return this.path.prediction}
  get state():string{return this.path.state}
  get delaySamples():number|null{return this.path.delaySamples}
  get updates():number{return this.path.updates}
  get reliableReturn():boolean{return this.path.reliableReturn}
  get preciseReturn():boolean{return this.path.preciseReturn}
  get returnAbsent():boolean{return this.path.returnAbsent}
  begin():void{this.ready=false;this.reference=this.input=null}
  reset():void{this.path.reset();this.cached.fill(0);this.begin()}
  process(r:Float32Array,x:Float32Array,y:Float32Array):void{
    if(this.ready&&(r!==this.reference||x!==this.input))throw Error('Shared echo frame mismatch')
    if(!this.ready){this.path.process(r,x,this.cached);this.ready=true;this.reference=r;this.input=x}
    y.set(this.cached)
  }
}

class PolicyCore extends Core {
  constructor(shared: EchoPath, readonly policyPath: ColdCandidatePath) { super(shared, policyPath) }
  get coldLocked(): boolean { return this.policyPath.coldLocked }
  get coldConfirmed(): boolean { return this.policyPath.coldConfirmed }
  get coldStats(): ColdStartStats { return this.policyPath.coldStats }
}

export class LinearReturnEcho extends Selector {
  private readonly shared:MemoPath
  private readonly candidateCore:PolicyCore
  constructor(){
    const shared=new MemoPath(),candidate=new ColdCandidatePath(),candidateCore=new PolicyCore(shared,candidate)
    super(new Core(shared,new OriginalPath()),candidateCore)
    this.shared=shared;this.candidateCore=candidateCore
  }
  get coldLocked():boolean{return this.candidateCore.coldLocked}
  get coldConfirmed():boolean{return this.candidateCore.coldConfirmed}
  get preciseReturn():boolean{return this.candidateCore.policyPath.preciseReturn}
  get returnAbsent():boolean{return this.candidateCore.returnAbsent}
  get removedPower():number{return this.candidateCore.policyPath.removedPower}
  get coldStats():ColdStartStats{return this.candidateCore.coldStats}
  process(r:Float32Array,x:Float32Array,y:Float32Array):void{this.shared.begin();super.process(r,x,y)}
  reset():void{super.reset()}
  dispose():void{this.reset()}
}
