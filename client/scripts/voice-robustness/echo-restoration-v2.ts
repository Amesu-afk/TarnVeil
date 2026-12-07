import { SMARTNET_FRAME, SMARTNET_HOP, SmartNetMultiresStft } from '../../src/lib/audio/smartnetDsp'
import { ResidualSpeechProtectionV2 } from './residual-speech-protection-v2'

export const AEC_V2_MULTIRES_ALIGNMENT_SAMPLES = 304
export const AEC_V2_LEGACY_ALIGNMENT_SAMPLES = SMARTNET_FRAME - SMARTNET_HOP
export const AEC_V2_RESTORE_ALPHA = .9
export const AEC_V2_RESTORE_ATTACK_BLOCKS = 2
export const AEC_V2_RESTORE_RELEASE_BLOCKS = 4

export interface AecRestoreEvidence {
  preciseReturn: boolean
  coldConfirmed: boolean
  returnAbsent: boolean
}

export interface EchoRestorationStats {
  processedBlocks: number
  eligibleBlocks: number
  guardedBlocks: number
  restoredBlocks: number
  zeroedBlocks: number
  weight: number
  targetWeight: number
  maxWeight: number
}

/** Deterministic two-block attack / four-block release envelope. */
export class AecV2WeightEnvelope {
  weight = 0
  target = 0
  maxWeight = 0
  private attackFrom = 0
  private attackRemaining = 0
  private releaseFrom = 0
  private releaseRemaining = 0

  advance(target: number): void {
    if (!Number.isFinite(target) || target < 0 || target > 1) throw new Error('Invalid AEC v2 restoration weight')
    if (target > this.weight) {
      if (this.attackRemaining === 0) {
        this.attackFrom = this.weight
        this.attackRemaining = AEC_V2_RESTORE_ATTACK_BLOCKS
      }
      this.releaseRemaining = 0
      this.attackRemaining--
      this.weight = this.attackFrom + (target - this.attackFrom)
        * (1 - this.attackRemaining / AEC_V2_RESTORE_ATTACK_BLOCKS)
      if (this.attackRemaining === 0) this.weight = target
    } else if (target < this.weight) {
      if (this.releaseRemaining === 0) {
        this.releaseFrom = this.weight
        this.releaseRemaining = AEC_V2_RESTORE_RELEASE_BLOCKS
      }
      this.attackRemaining = 0
      this.releaseRemaining--
      this.weight = this.releaseFrom + (target - this.releaseFrom)
        * (1 - this.releaseRemaining / AEC_V2_RESTORE_RELEASE_BLOCKS)
      if (this.releaseRemaining === 0) this.weight = target
    } else {
      this.weight = target
      this.attackRemaining = this.releaseRemaining = 0
    }
    this.target = target
    this.maxWeight = Math.max(this.maxWeight, this.weight)
  }

  reset(): void {
    this.weight = this.target = this.maxWeight = 0
    this.attackFrom = this.attackRemaining = this.releaseFrom = this.releaseRemaining = 0
  }
}

export function aecV2AlignmentSamples(multires: boolean): number {
  return multires ? AEC_V2_MULTIRES_ALIGNMENT_SAMPLES : AEC_V2_LEGACY_ALIGNMENT_SAMPLES
}

/** Source sample corresponding to a synthesized modelPcm sample. */
export function aecV2AlignedSourceSample(modelSample: number, multires: boolean): number {
  return modelSample - aecV2AlignmentSamples(multires)
}

/**
 * Sample-exact sidechain copier used by the alignment test. Negative and tail
 * positions are digital zero; no target-derived or correlation-derived shift
 * is permitted.
 */
export function copyAecV2AlignedSidechain(source: Float32Array, modelSample: number,
  multires: boolean, output: Float32Array): void {
  const start = aecV2AlignedSourceSample(modelSample, multires)
  for (let i = 0; i < output.length; i++) {
    const at = start + i
    output[i] = at >= 0 && at < source.length ? source[at] : 0
  }
}

export class EchoRestorationV2 {
  private readonly inputFramer = new SmartNetMultiresStft()
  private readonly referenceFramer = new SmartNetMultiresStft()
  private readonly outputFramer = new SmartNetMultiresStft()
  private readonly guard = new ResidualSpeechProtectionV2()
  private readonly inputSpectrum = new Float32Array(1026)
  private readonly inputFine = new Float32Array(1028)
  private readonly referenceSpectrum = new Float32Array(1026)
  private readonly referenceFine = new Float32Array(1028)
  private readonly outputSpectrum = new Float32Array(1026)
  private readonly outputFine = new Float32Array(1028)
  private readonly envelope = new AecV2WeightEnvelope()
  private disposed = false
  private processedBlocks = 0
  private eligibleBlocks = 0
  private guardedBlocks = 0
  private restoredBlocks = 0
  private zeroedBlocks = 0

  constructor(readonly synthesisDelaySamples: number = AEC_V2_MULTIRES_ALIGNMENT_SAMPLES) {
    if (synthesisDelaySamples !== AEC_V2_MULTIRES_ALIGNMENT_SAMPLES
      && synthesisDelaySamples !== AEC_V2_LEGACY_ALIGNMENT_SAMPLES) {
      throw new Error('Unsupported AEC v2 synthesis alignment')
    }
  }

  get currentWeight(): number { return this.envelope.weight }
  get isDisposed(): boolean { return this.disposed }
  stats(): EchoRestorationStats {
    return { processedBlocks: this.processedBlocks, eligibleBlocks: this.eligibleBlocks,
      guardedBlocks: this.guardedBlocks, restoredBlocks: this.restoredBlocks,
      zeroedBlocks: this.zeroedBlocks, weight: this.envelope.weight, targetWeight: this.envelope.target,
      maxWeight: this.envelope.maxWeight }
  }

  reset(): void {
    this.inputFramer.reset(); this.referenceFramer.reset(); this.outputFramer.reset(); this.guard.reset()
    this.envelope.reset()
    this.processedBlocks = this.eligibleBlocks = this.guardedBlocks = this.restoredBlocks = this.zeroedBlocks = 0
  }

  dispose(): void {
    this.reset()
    this.disposed = true
  }

  process(delayedAec: Float32Array, delayedRawMic: Float32Array, delayedReference: Float32Array,
    output: Float32Array, evidence: AecRestoreEvidence): void {
    if (this.disposed) throw new Error('AEC v2 echo restoration is disposed')
    if ([delayedAec, delayedRawMic, delayedReference, output].some(x => x.length !== SMARTNET_HOP)) {
      throw new Error('AEC v2 echo restoration expects 480-sample blocks')
    }
    if (![delayedAec, delayedRawMic, delayedReference, output].every(x => x.every(Number.isFinite))) {
      throw new Error('AEC v2 echo restoration received non-finite audio')
    }
    this.processedBlocks++
    let inputPower = 0, removedPower = 0, rawPower = 0, allZero = true
    for (let i = 0; i < SMARTNET_HOP; i++) {
      const aec = delayedAec[i], raw = delayedRawMic[i]
      inputPower += aec * aec
      removedPower += (raw - aec) * (raw - aec)
      rawPower += raw * raw
      if (aec !== 0) allZero = false
    }
    const eligible = (evidence.preciseReturn || evidence.coldConfirmed) && !evidence.returnAbsent
      && removedPower >= .01 * inputPower
    if (!eligible) {
      this.envelope.advance(0)
      if (this.envelope.weight === 0) return
      this.blend(delayedAec, output)
      return
    }

    this.eligibleBlocks++
    this.inputFramer.analyze(delayedAec, this.inputSpectrum, this.inputFine)
    this.referenceFramer.analyze(delayedReference, this.referenceSpectrum, this.referenceFine)
    this.outputFramer.analyze(output, this.outputSpectrum, this.outputFine)
    this.guard.observe(this.inputSpectrum)
    const rawDb = 20 * Math.log10(Math.max(Math.sqrt(rawPower / SMARTNET_HOP), 1e-12))
    const target = this.guard.echoRestoreWeight(this.inputFine, this.referenceFine, this.outputFine, rawDb)
    this.guardedBlocks++
    this.envelope.advance(target)

    // A confirmed all-zero AEC block is authoritative. Leaving a neural
    // residual here creates a finite/digital-zero ratio artifact downstream.
    if (allZero) {
      output.fill(0)
      this.zeroedBlocks++
      return
    }
    // This early return is intentional: weight zero must not round even one
    // sample through the blend expression.
    if (this.envelope.weight === 0) return
    this.blend(delayedAec, output)
  }

  private blend(delayedAec: Float32Array, output: Float32Array): void {
    for (let i = 0; i < SMARTNET_HOP; i++) {
      output[i] += AEC_V2_RESTORE_ALPHA * this.envelope.weight * (delayedAec[i] - output[i])
    }
    this.restoredBlocks++
  }
}
