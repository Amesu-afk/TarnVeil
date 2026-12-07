import { LinearReturnEcho as Selector } from './selected-delay-return'
import type { EchoPath } from './shared-echo-core'
import { ReferenceEvidence } from './aec-evidence-kernel'
import { ReturnPresence } from './return-presence'
import { SpectralReturnPresence } from './aec-spectral-kernel'
import { DelayScanKernel } from './aec-delay-scan-kernel'
import { AecKernel } from './aec-kernel'
import { ColdStartPolicy } from './aec-cold-start-policy'

// Research-only CPU clone of shared-selected-delay-return-v2.ts. The three causal
// predictors still own independent filters and selector state. Only identical
// input history, frame clock and reference-only delay evidence are shared.
const HOP = 480, HISTORY = 131072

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

class SharedStream {
  readonly reference = new Float32Array(HISTORY)
  readonly incoming = new Float32Array(HISTORY)
  readonly evidence = new ReferenceEvidence()
  total = 0
  frames = 0
  supported = false
  incomingZero = true
  coarseReady = false
  coarseDelay: number | null = null
  coarseGain = 0
  private readonly scanKernel = new DelayScanKernel()
  private readonly scanIncoming = this.scanKernel.incoming
  private readonly scanReference = this.scanKernel.reference

  append(reference: Float32Array, incoming: Float32Array): void {
    for (let i = 0; i < HOP; i++, this.total++) {
      const at = this.total % HISTORY
      this.reference[at] = reference[i]
      this.incoming[at] = incoming[i]
    }
    this.supported = this.evidence.update(reference, incoming)
    this.frames++
    this.coarseReady = false
    this.coarseDelay = null
    this.coarseGain = 0
  }

  reset(): void {
    this.reference.fill(0); this.incoming.fill(0); this.evidence.reset()
    this.total = this.frames = 0
    this.supported = false; this.incomingZero = true
    this.coarseReady = false; this.coarseDelay = null; this.coarseGain = 0
  }

  at(buffer: Float32Array, sample: number): number {
    return sample < 0 || sample < this.total - HISTORY ? 0 : buffer[sample % HISTORY]
  }

  // The coarse scan is reference-only and therefore identical in all three
  // predictors. Guard validation remains predictor-specific below.
  refineCoarse(): boolean {
    if (this.coarseReady) return this.coarseDelay !== null
    this.coarseReady = true
    this.coarseDelay = null
    if (this.evidence.delayMs === null) return false
    const coarse = Math.round(this.evidence.delayMs * 48)
    const from = this.total - 4096
    const maximumDelay = coarse + 48
    const referenceBase = from - maximumDelay
    const incoming = this.scanIncoming, reference = this.scanReference
    for (let i = 0; i < 4096; i++) incoming[i] = this.at(this.incoming, from + i)
    for (let i = 0; i < 4096 + maximumDelay; i++) reference[i] = this.at(this.reference, referenceBase + i)
    const delay = this.scanKernel.refine(coarse)
    if (delay < 0) return false
    this.coarseDelay = delay
    this.coarseGain = this.scanKernel.gain
    return true
  }
}

class SharedCore {
  private readonly accepted: EchoPath
  private readonly stable: EchoPath
  private readonly a = new Float32Array(480)
  private readonly b = new Float32Array(480)
  private readonly acceptedPresence = new ReturnPresence()
  private readonly spectral = new SpectralReturnPresence()
  private releaseWeight = 0
  spectralReleaseBlocks = 0
  private readonly dot = new Float64Array(64)
  private readonly power = new Float64Array(64)
  private cursor = 0
  private weight = 0
  private wanted = 0
  selectedAcceptedBlocks = 0
  switches = 0
  absenceBlocks = 0
  selectorGain = 0
  selectorLower = -Infinity
  selectorUpper = Infinity

  constructor(accepted: EchoPath, stable: EchoPath) { this.accepted = accepted; this.stable = stable }
  get state(): string { return this.accepted.state === 'failed' && this.stable.state === 'failed' ? 'failed' : 'active' }
  get delaySamples(): number | null { return this.weight > .5 ? this.accepted.delaySamples : this.stable.delaySamples }
  get rejectedDelayMoves(): number { return this.stable.rejectedDelayMoves ?? 0 }
  get updates(): number { return this.accepted.updates + this.stable.updates }
  get returnAbsent(): boolean { return this.stable.returnAbsent && this.acceptedPresence.absent }

  reset(): void {
    this.accepted.reset(); this.stable.reset(); this.acceptedPresence.reset(); this.spectral.reset()
    this.a.fill(0); this.b.fill(0); this.dot.fill(0); this.power.fill(0)
    this.cursor = this.weight = this.wanted = this.selectedAcceptedBlocks = this.switches = this.absenceBlocks = this.selectorGain = 0
    this.selectorLower = -Infinity; this.selectorUpper = Infinity
    this.releaseWeight = this.spectralReleaseBlocks = 0
  }

  process(reference: Float32Array, incoming: Float32Array, output: Float32Array): void {
    this.accepted.process(reference, incoming, this.a); this.stable.process(reference, incoming, this.b)
    if (this.accepted.state === 'failed') { output.set(this.b); return }
    if (this.stable.state === 'failed') { output.set(this.a); return }
    const release = this.spectral.update(this.stable.prediction, incoming, this.stable.preciseReturn), oldRelease = this.releaseWeight
    this.releaseWeight += .65 * ((release ? 1 : 0) - this.releaseWeight)
    if (this.releaseWeight < 1e-6) this.releaseWeight = 0
    if (this.releaseWeight > 1 - 1e-6) this.releaseWeight = 1
    if (release) this.spectralReleaseBlocks++
    let returnCross = 0, returnPower = 0, inputPower = 0
    for (let i = 0; i < 480; i++) {
      const estimate = this.accepted.prediction[i]
      returnCross += estimate * incoming[i]; returnPower += estimate * estimate; inputPower += incoming[i] * incoming[i]
    }
    if (this.accepted.reliableReturn) this.acceptedPresence.update(returnCross, returnPower, inputPower)
    else this.acceptedPresence.reset()
    if (this.returnAbsent) this.absenceBlocks++
    if (this.stable.returnAbsent) this.wanted = this.acceptedPresence.absent ? 0 : 1
    const old = this.weight; this.weight += .2 * (this.wanted - this.weight)
    if (this.weight > .5) this.selectedAcceptedBlocks++
    let dot = 0, power = 0
    for (let i = 0; i < 480; i++) {
      const difference = this.b[i] - this.a[i], weight = old + (this.weight - old) * (i + 1) / 480
      const processed = this.b[i] - weight * difference, releaseWeight = oldRelease + (this.releaseWeight - oldRelease) * (i + 1) / 480
      output[i] = releaseWeight === 1 ? incoming[i] : processed + (incoming[i] - processed) * releaseWeight
      dot += difference * this.b[i]; power += difference * difference
    }
    this.dot[this.cursor] = dot; this.power[this.cursor] = power; this.cursor = (this.cursor + 1) % 64
    let sum = 0, total = 0, squares = 0, count = 0
    for (let i = 0; i < 64; i++) if (this.power[i] > 1e-14) { sum += this.dot[i]; total += this.power[i]; squares += this.power[i] ** 2; count++ }
    const effective = total * total / Math.max(squares, 1e-30)
    if (count < 32 || effective < 16 || total < 1e-10 || this.stable.returnAbsent) return
    const gain = sum / total; let variance = 0
    for (let i = 0; i < 64; i++) if (this.power[i] > 1e-14) variance += (this.dot[i] - gain * this.power[i]) ** 2 / this.power[i]
    const uncertainty = 3 * Math.sqrt(variance / total / (effective - 1))
    this.selectorGain = gain; this.selectorLower = gain - uncertainty; this.selectorUpper = gain + uncertainty
    const target = this.selectorLower > .5 ? 1 : this.selectorUpper < .5 ? 0 : this.wanted
    if (target !== this.wanted) { this.wanted = target; this.switches++ }
  }
}

class StablePath implements EchoPath {
  readonly prediction: Float32Array
  private readonly kernel = new AecKernel()
  private readonly residualEvidence = new ReferenceEvidence()
  private readonly presence = new ReturnPresence()
  private readonly previous = new Float32Array(HOP)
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
  state = 'active'
  get reliableReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.04 }
  get returnAbsent(): boolean { return this.reliableReturn&&this.presence.absent }
  get preciseReturn(): boolean { return this.delaySamples!==null&&this.residualFloor<.0001 }

  constructor(private readonly stream: SharedStream, private readonly options: { disablePresence?: boolean; disableGrowth?: boolean; disableDelayValidation?: boolean; disableCoherentLearning?: boolean; legacyLearning?: boolean; guardReliableDelay?: boolean } = {}) {
    this.prediction = this.kernel.prediction
  }

  private clearFilter(): void {
    this.kernel.clear(); this.previous.fill(0); this.updates = 0
    this.trust = 1; this.residualFloor = .25
    this.calibration.fill(0); this.calibrationCount = 0
    this.residualEvidence.reset(); this.presence.reset()
  }

  reset(): void {
    this.stream.reset()
    this.clearFilter(); this.kernel.reset(); this.delaySamples = null; this.state = 'active'
    this.prediction.fill(0)
    this.pendingDelay = null; this.pendingCount = this.rejectedDelayMoves = this.absenceBlocks = this.coherentUpdates = this.growthFreezes = 0
  }

  private refineDelay(): number | null {
    if (!this.stream.refineCoarse()) return null
    const delay = this.stream.coarseDelay!
    this.initialGain = this.stream.coarseGain
    const candidate = Math.max(0, delay - 16)
    if (!this.options.disableDelayValidation && (this.options.guardReliableDelay ? this.reliableReturn : this.residualFloor < .0001) && this.delaySamples !== null && Math.abs(candidate - this.delaySamples) > 24) {
      const incumbent = this.delaySamples + this.initialTap
      for (const [start,end] of [[this.stream.total - 4096,this.stream.total - 2048],[this.stream.total - 2048,this.stream.total]]) {
        let xyOld = 0, xxOld = 0, xyNew = 0, xxNew = 0, yy = 0
        for (let at = start; at < end; at += 2) {
          const old = this.stream.at(this.stream.reference,at - incumbent), next = this.stream.at(this.stream.reference,at - delay), y = this.stream.at(this.stream.incoming,at)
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
    const supported = this.stream.supported
    if (supported && this.stream.frames % 10 === 0) {
      const candidate = this.refineDelay()
      if (candidate !== null && (this.delaySamples === null || Math.abs(candidate - this.delaySamples) > 24)) {
        this.clearFilter(); this.delaySamples = candidate
        this.kernel.configure(this.initialTap, Math.max(-1.5, Math.min(1.5, this.initialGain)))
        for (let i = 0; i < HOP; i++) this.previous[i] = this.stream.at(this.stream.reference, this.stream.total - HOP * 2 + i - this.delaySamples)
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { this.prediction.fill(0); output.set(incoming); return }
    const block = this.kernel.block
    block.set(this.previous)
    for (let i = 0; i < HOP; i++) block[HOP + i] = this.stream.at(this.stream.reference, this.stream.total - HOP + i - this.delaySamples)
    for (let i = 0; i < HOP; i++) this.previous[i] = block[HOP + i]
    this.kernel.input.set(incoming)
    this.kernel.predict()
    const stats = this.kernel.stats
    const cross = stats[4], predicted = stats[5], inputPower = stats[2], residualPower = stats[3]
    if(!this.reliableReturn)this.presence.reset()
    const absent = this.options.disablePresence||!this.reliableReturn ? false : this.presence.update(cross,predicted,inputPower)
    if (absent) this.absenceBlocks++
    const oldTrust = this.trust
    if (stats[1] > 1e-12) {
      const target = absent ? 0 : Math.max(0, Math.min(1.25, stats[0] / stats[1]))
      this.trust += (absent ? .5 : .04) * (target - this.trust)
    }
    if (!this.kernel.finish(oldTrust, this.trust, this.stream.incomingZero)) {
      this.state = 'failed'; output.set(incoming); return
    }
    output.set(this.kernel.output)
    const ratio = residualPower / Math.max(inputPower, 1e-20)
    const residualSupported = this.residualEvidence.update(reference,this.kernel.residual)
    const coherentResidual = residualSupported && this.residualEvidence.correlation > .85
    const growth = !this.options.disableGrowth && ratio > Math.max(.0001, this.residualFloor * 4)
    if (growth && supported) this.growthFreezes++
    if(this.options.legacyLearning&&inputPower>1e-12)this.residualFloor=Math.max(1e-8,Math.min(this.residualFloor*1.002+1e-8,.9*this.residualFloor+.1*ratio))
    else if (!this.options.legacyLearning && inputPower > 1e-12 && predicted > 1e-12) {
      this.calibration[this.calibrationCount++] = Math.min(1,ratio)
      if (this.calibrationCount === this.calibration.length) {
        this.calibration.sort()
        this.residualFloor = Math.max(1e-8,Math.min(this.residualFloor,this.calibration[Math.floor(.9 * (this.calibration.length - 1))]))
        this.calibrationCount = 0
      }
    }
    const learningLimit = this.options.legacyLearning ? Math.min(.25,Math.max(.04,this.residualFloor*4)) : coherentResidual && !this.options.disableCoherentLearning ? .25 : .04
    const learn = supported && this.stream.evidence.correlation > .9 && residualPower < learningLimit * inputPower && !growth && !absent
    if (learn && ratio >= .04) this.coherentUpdates++
    this.kernel.adapt(learn)
    if (learn) this.updates++
  }
}

export class ColdCandidatePath implements EchoPath {
  readonly prediction: Float32Array
  private readonly kernel = new AecKernel()
  private readonly residualEvidence = new ReferenceEvidence()
  private readonly presence = new ReturnPresence()
  private readonly policy = new ColdStartPolicy()
  private readonly previous = new Float32Array(HOP)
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

  private readonly stream: SharedStream
  private readonly ownsStream: boolean

  constructor(stream?: SharedStream) {
    this.stream = stream ?? new SharedStream()
    this.ownsStream = stream === undefined
    this.prediction = this.kernel.prediction
  }

  private clearFilter(): void {
    this.kernel.clear(); this.previous.fill(0); this.updates = 0
    this.trust = 1; this.residualFloor = .25
    this.calibration.fill(0); this.calibrationCount = 0
    this.residualEvidence.reset(); this.presence.reset()
    this.adaptationRevision++
  }

  reset(): void {
    this.stream.reset()
    this.clearFilter(); this.kernel.reset(); this.delaySamples = null; this.state = 'active'
    this.prediction.fill(0)
    this.pendingDelay = null; this.pendingCount = this.rejectedDelayMoves = this.absenceBlocks = this.coherentUpdates = this.growthFreezes = 0
    this.policy.reset(); this.delayRevision = this.adaptationRevision = 0; this.removedPower = 0
  }

  private refineDelay(): number | null {
    if (this.delaySamples !== null && !this.policy.canMoveDelay(this.stream.evidence.correlation)) return null
    if (!this.stream.refineCoarse()) return null
    const delay = this.stream.coarseDelay!
    this.initialGain = this.stream.coarseGain
    const candidate = Math.max(0, delay - 16)
    if (this.delaySamples !== null && Math.abs(candidate - this.delaySamples) > 24) {
      const incumbent = this.delaySamples + this.initialTap
      for (const [start,end] of [[this.stream.total - 4096,this.stream.total - 2048],[this.stream.total - 2048,this.stream.total]]) {
        let xyOld = 0, xxOld = 0, xyNew = 0, xxNew = 0, yy = 0
        for (let at = start; at < end; at += 2) {
          const old = this.stream.at(this.stream.reference,at - incumbent), next = this.stream.at(this.stream.reference,at - delay), y = this.stream.at(this.stream.incoming,at)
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
    if (this.ownsStream) {
      if ([reference,incoming,output].some(a => a.length !== HOP)) throw Error('Expected 48kHz 10ms blocks')
      let incomingZero = true
      for (let i = 0; i < HOP; i++) if (!Number.isFinite(reference[i])) throw Error('Invalid audio input')
      for (let i = 0; i < HOP; i++) {
        if (!Number.isFinite(incoming[i])) throw Error('Invalid audio input')
        if (incoming[i] !== 0) incomingZero = false
      }
      this.stream.incomingZero = incomingZero
      this.stream.append(reference,incoming)
    }
    const supported = this.stream.supported
    let frozen = this.policy.coldLocked
    if (!frozen && this.stream.frames % 10 === 0) {
      const acquisition = this.policy.classify(this.stream.frames, this.delaySamples, this.stream.evidence.correlation, this.stream.evidence.accepted, supported)
      if (acquisition !== null) {
        const candidate = this.refineDelay()
        if (candidate !== null && (this.delaySamples === null || Math.abs(candidate - this.delaySamples) > 24)) {
          this.clearFilter(); this.delaySamples = candidate; this.delayRevision++
          this.kernel.configure(this.initialTap, Math.max(-1.5, Math.min(1.5, this.initialGain)))
          for (let i = 0; i < HOP; i++) this.previous[i] = this.stream.at(this.stream.reference, this.stream.total - HOP * 2 + i - this.delaySamples)
          if (acquisition === 'cold') { this.policy.startColdLock(); frozen = true }
        }
      }
    }
    if (this.delaySamples === null || this.state === 'failed') { this.removedPower = 0; this.prediction.fill(0); output.set(incoming); return }
    const block = this.kernel.block
    block.set(this.previous)
    for (let i = 0; i < HOP; i++) block[HOP + i] = this.stream.at(this.stream.reference, this.stream.total - HOP + i - this.delaySamples)
    for (let i = 0; i < HOP; i++) this.previous[i] = block[HOP + i]
    this.kernel.input.set(incoming)
    this.kernel.predict(frozen)
    const stats = this.kernel.stats
    const cross = stats[4], predicted = stats[5], inputPower = stats[2], residualPower = stats[3]
    if (!this.reliableReturn) this.presence.reset()
    const absent = this.presence.update(cross,predicted,inputPower)
    if (absent) this.absenceBlocks++
    const oldTrust = this.trust
    if (!frozen && stats[1] > 1e-12) {
      const target = absent ? 0 : Math.max(0, Math.min(1.25, stats[0] / stats[1]))
      this.trust += (absent ? .5 : .04) * (target - this.trust)
      this.adaptationRevision++
    }
    if (!this.kernel.finish(oldTrust, this.trust, this.stream.incomingZero)) {
      this.state = 'failed'; this.removedPower = 0; output.set(incoming); return
    }
    output.set(this.kernel.output)
    this.removedPower = stats[6]
    const ratio = residualPower / Math.max(inputPower, 1e-20)
    const residualSupported = this.residualEvidence.update(reference,this.kernel.residual)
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
      const learn = supported && this.stream.evidence.correlation > .9 && residualPower < learningLimit * inputPower && !growth && !absent
      if (learn && ratio >= .04) this.coherentUpdates++
      this.kernel.adapt(learn)
      if (learn) { this.updates++; this.adaptationRevision++ }
    } else {
      this.kernel.adapt(false)
    }
    if (frozen) this.policy.observeLockBlock(supported, this.stream.evidence.correlation)
  }
}

class MemoPath implements EchoPath {
  private readonly path: StablePath
  private readonly cached = new Float32Array(480)
  private ready = false
  private reference: Float32Array | null = null
  private input: Float32Array | null = null
  get prediction(): Float32Array { return this.path.prediction }
  get state(): string { return this.path.state }
  get delaySamples(): number | null { return this.path.delaySamples }
  get updates(): number { return this.path.updates }
  get reliableReturn(): boolean { return this.path.reliableReturn }
  get preciseReturn(): boolean { return this.path.preciseReturn }
  get returnAbsent(): boolean { return this.path.returnAbsent }
  constructor(stream: SharedStream) { this.path = new StablePath(stream, {legacyLearning:true,disablePresence:true,disableDelayValidation:true}) }
  begin(): void { this.ready = false; this.reference = this.input = null }
  reset(): void { this.path.reset(); this.cached.fill(0); this.begin() }
  process(r: Float32Array,x: Float32Array,y: Float32Array): void {
    if(this.ready&&(r!==this.reference||x!==this.input))throw Error('Shared echo frame mismatch')
    if(!this.ready){this.path.process(r,x,this.cached);this.ready=true;this.reference=r;this.input=x}
    y.set(this.cached)
  }
}

class PolicyCore extends SharedCore {
  constructor(shared: EchoPath, readonly policyPath: ColdCandidatePath) { super(shared, policyPath) }
  get coldLocked(): boolean { return this.policyPath.coldLocked }
  get coldConfirmed(): boolean { return this.policyPath.coldConfirmed }
  get coldStats(): ColdStartStats { return this.policyPath.coldStats }
}

export class LinearReturnEcho extends Selector {
  private readonly shared: MemoPath
  private readonly stream: SharedStream
  private readonly candidateCore: PolicyCore
  constructor() {
    const stream = new SharedStream()
    const shared = new MemoPath(stream)
    const candidate = new ColdCandidatePath(stream)
    const candidateCore = new PolicyCore(shared, candidate)
    super(new SharedCore(shared,new StablePath(stream)),candidateCore)
    this.shared = shared
    this.stream = stream
    this.candidateCore = candidateCore
  }
  get coldLocked(): boolean { return this.candidateCore.coldLocked }
  get coldConfirmed(): boolean { return this.candidateCore.coldConfirmed }
  get preciseReturn(): boolean { return this.candidateCore.policyPath.preciseReturn }
  get returnAbsent(): boolean { return this.candidateCore.returnAbsent }
  get removedPower(): number { return this.candidateCore.policyPath.removedPower }
  get coldStats(): ColdStartStats { return this.candidateCore.coldStats }
  process(r: Float32Array,x: Float32Array,y: Float32Array): void {
    this.shared.begin()
    if ([r,x,y].some(a => a.length !== HOP)) throw Error('Expected 48kHz 10ms blocks')
    let incomingZero = true
    for (let i = 0; i < HOP; i++) if (!Number.isFinite(r[i])) throw Error('Invalid audio input')
    for (let i = 0; i < HOP; i++) {
      if (!Number.isFinite(x[i])) throw Error('Invalid audio input')
      if (x[i] !== 0) incomingZero = false
    }
    this.stream.incomingZero = incomingZero
    this.stream.append(r,x)
    super.process(r,x,y)
  }
  reset(): void { super.reset() }
  dispose(): void { this.reset() }
}
