import type { InputNoiseKind } from './clickSuppression'

// TarnVeil Click Suppressor v2 is the sample-domain transient stage used only by
// SmartNet. It intentionally does not share model weights or DSP code with any
// third-party denoiser. A short lookahead lets us replace the click front using
// samples on both sides of the impulse instead of muting an entire speech frame.
export const CLICK_V2_LOOKAHEAD_MS = 8

const CROSSOVER_HZ = 2_800
const CROSSOVER_POLES = 3
const FAST_MS = 0.25
// Crest: the instantaneous envelope against a six-millisecond one. A key impact
// rises inside a millisecond and a spoken onset over tens, so this tells them
// apart without reference to any absolute level.
const MEDIUM_MS = 6
const CREST_HINTED = 2.0
const CREST_SPEECH = 2.6
const CREST_QUIET = 2.2
// The bar a candidate is measured against used to be a peak follower, which
// dense typing dragged upwards until nothing could clear it any more: measured
// on a real recording, 94 % of keystrokes were rejected by that one comparison
// and only 4 % were caught. A keystroke lasts about two milliseconds and they
// arrive every forty-five, so a median over the last fifty is the background
// between them and impulses cannot move it.
const MEDIAN_WINDOW_MS = 48
const MEDIAN_HOP_MS = 1
const REFERENCE_ATTACK_MS = 18
const REFERENCE_RELEASE_MS = 220
const SPEECH_ATTACK_MS = 4
const SPEECH_RELEASE_MS = 45
const SPEECH_LEVEL = 0.006
const ABSOLUTE_FLOOR = 0.0012
const POINTER_ARM_MS = 70
const KEYBOARD_ARM_MS = 70
const PRE_ROLL_MS = 1.2
const POINTER_REPAIR_MS = 6.4
const KEYBOARD_REPAIR_MS = 6.4
const ACOUSTIC_REPAIR_MS = 5.6
const SILENT_KEYBOARD_TAIL_MS = 80
const SILENT_POINTER_TAIL_MS = 8
const SILENT_ACOUSTIC_TAIL_MS = 6
const SPEECH_POINTER_TAIL_MS = 5
const SPEECH_ACOUSTIC_TAIL_MS = 1
const REFRACTORY_MS = 7
const WARMUP_MS = 50
const ZCR_WINDOW_MS = 1
const SPEECH_CLICK_ZCR = 0.28

interface RepairEvent {
  start: number
  end: number
  tailEnd: number
  lowKeep: number
  highKeep: number
  tailLowKeep: number
  tailHighKeep: number
  silenceTail: boolean
  tailHold: number
}

function onePole(ms: number, sampleRate: number): number {
  return 1 - Math.exp(-1 / ((ms / 1000) * sampleRate))
}

function samples(ms: number, sampleRate: number): number {
  return Math.max(1, Math.round((ms / 1000) * sampleRate))
}

function mix(from: number, to: number, amount: number): number {
  return from + (to - from) * amount
}

export class ClickSuppressorV2 {
  private readonly sampleRate: number
  private readonly crossover: number
  private readonly fastCoef: number
  private readonly mediumCoef: number
  private readonly referenceAttackCoef: number
  private readonly referenceReleaseCoef: number
  private readonly speechAttackCoef: number
  private readonly speechReleaseCoef: number
  private readonly lookaheadSamples: number
  private readonly preRollSamples: number
  private readonly pointerRepairSamples: number
  private readonly keyboardRepairSamples: number
  private readonly acousticRepairSamples: number
  private readonly pointerArmSamples: number
  private readonly keyboardArmSamples: number
  private readonly refractorySamples: number
  private readonly warmupSamples: number
  private readonly speechConfirmationSamples: number
  private readonly medianRing: Float64Array
  private readonly medianSorted: Float64Array
  private readonly medianHop: number
  private readonly rawRing: Float32Array
  private readonly lowRing: Float32Array
  private readonly speechRing: Uint8Array
  private readonly crossingRing: Uint8Array
  private readonly detectLow = new Float64Array(CROSSOVER_POLES)

  private cursor = 0
  private fastEnvelope = 0
  private mediumEnvelope = 0
  private medianCursor = 0
  private medianCountdown = 0
  private medianValue = 0
  private referencePeak = 0
  private speechEnvelope = 0
  private previousHigh = 0
  private previousSignedHigh = 0
  private crossingIndex = 0
  private crossingCount = 0
  private pointerArm = 0
  private keyboardArm = 0
  private refractory = 0
  private speechPresence = 0
  private speechConfirmation = 0
  private events: RepairEvent[] = []
  detections = 0

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate
    this.crossover = 1 - Math.exp((-2 * Math.PI * CROSSOVER_HZ) / sampleRate)
    this.fastCoef = onePole(FAST_MS, sampleRate)
    this.mediumCoef = onePole(MEDIUM_MS, sampleRate)
    this.referenceAttackCoef = onePole(REFERENCE_ATTACK_MS, sampleRate)
    this.referenceReleaseCoef = onePole(REFERENCE_RELEASE_MS, sampleRate)
    this.speechAttackCoef = onePole(SPEECH_ATTACK_MS, sampleRate)
    this.speechReleaseCoef = onePole(SPEECH_RELEASE_MS, sampleRate)
    this.lookaheadSamples = samples(CLICK_V2_LOOKAHEAD_MS, sampleRate)
    this.preRollSamples = samples(PRE_ROLL_MS, sampleRate)
    this.pointerRepairSamples = samples(POINTER_REPAIR_MS, sampleRate)
    this.keyboardRepairSamples = samples(KEYBOARD_REPAIR_MS, sampleRate)
    this.acousticRepairSamples = samples(ACOUSTIC_REPAIR_MS, sampleRate)
    this.pointerArmSamples = samples(POINTER_ARM_MS, sampleRate)
    this.keyboardArmSamples = samples(KEYBOARD_ARM_MS, sampleRate)
    this.refractorySamples = samples(REFRACTORY_MS, sampleRate)
    this.warmupSamples = samples(WARMUP_MS, sampleRate)
    this.speechConfirmationSamples = samples(3, sampleRate)
    const capacity = this.lookaheadSamples + this.keyboardRepairSamples + this.preRollSamples + 16
    this.rawRing = new Float32Array(capacity)
    this.lowRing = new Float32Array(capacity)
    this.speechRing = new Uint8Array(capacity)
    this.crossingRing = new Uint8Array(samples(ZCR_WINDOW_MS, sampleRate))
    this.medianRing = new Float64Array(Math.round(MEDIAN_WINDOW_MS / MEDIAN_HOP_MS))
    this.medianSorted = new Float64Array(this.medianRing.length)
    this.medianHop = samples(MEDIAN_HOP_MS, sampleRate)
  }

  reset(): void {
    this.rawRing.fill(0)
    this.lowRing.fill(0)
    this.speechRing.fill(0)
    this.crossingRing.fill(0)
    this.medianRing.fill(0)
    this.medianSorted.fill(0)
    this.detectLow.fill(0)
    this.cursor = 0
    this.fastEnvelope = 0
    this.mediumEnvelope = 0
    this.medianCursor = 0
    this.medianCountdown = 0
    this.medianValue = 0
    this.referencePeak = 0
    this.speechEnvelope = 0
    this.previousHigh = 0
    this.previousSignedHigh = 0
    this.crossingIndex = 0
    this.crossingCount = 0
    this.pointerArm = 0
    this.keyboardArm = 0
    this.refractory = 0
    this.speechPresence = 0
    this.speechConfirmation = 0
    this.events = []
    this.detections = 0
  }

  // UI events never attenuate audio by themselves. They only lower the acoustic
  // confirmation threshold for a short period, so a silent key cannot punch a
  // hole into a word and event timing never records the key or pointer contents.
  hintInputNoise(kind: InputNoiseKind = 'pointer'): void {
    if (kind === 'keyboard') {
      this.keyboardArm = Math.max(this.keyboardArm, this.keyboardArmSamples)
    } else {
      this.pointerArm = Math.max(this.pointerArm, this.pointerArmSamples)
    }
  }

  private lowpass(sample: number): number {
    let value = sample
    for (let pole = 0; pole < this.detectLow.length; pole++) {
      this.detectLow[pole] += (value - this.detectLow[pole]) * this.crossover
      value = this.detectLow[pole]
    }
    return value
  }

  private ringIndex(absoluteIndex: number): number {
    const index = absoluteIndex % this.rawRing.length
    return index < 0 ? index + this.rawRing.length : index
  }

  private readRaw(absoluteIndex: number): number {
    return this.rawRing[this.ringIndex(absoluteIndex)]
  }

  private readLow(absoluteIndex: number): number {
    return this.lowRing[this.ringIndex(absoluteIndex)]
  }

  private addRepairEvent(at: number, speechPresent: boolean, keyboard: boolean, pointer: boolean): void {
    const duration = keyboard
      ? this.keyboardRepairSamples
      : pointer
        ? this.pointerRepairSamples
        : this.acousticRepairSamples
    const tail = speechPresent && keyboard
      ? 0
      : samples(
          speechPresent
            ? pointer ? SPEECH_POINTER_TAIL_MS : SPEECH_ACOUSTIC_TAIL_MS
            : keyboard
              ? SILENT_KEYBOARD_TAIL_MS
              : pointer
                ? SILENT_POINTER_TAIL_MS
                : SILENT_ACOUSTIC_TAIL_MS,
          this.sampleRate,
        )
    const event: RepairEvent = {
      start: at - this.preRollSamples,
      end: at + duration,
      tailEnd: at + duration + tail,
      // The actual low band contains the body of speech. Even during a confirmed
      // click we keep most of it and repair mainly the transient-heavy high band.
      lowKeep: speechPresent
        ? keyboard ? 0.50 : pointer ? 0.22 : 0.72
        : keyboard ? 0.025 : 0.08,
      highKeep: speechPresent ? pointer ? 0.005 : 0.015 : 0.005,
      tailLowKeep: speechPresent
        ? keyboard ? 0.68 : pointer ? 0.78 : 0.78
        : keyboard ? 0.025 : pointer ? 0.08 : 0.12,
      tailHighKeep: speechPresent ? pointer ? 0.02 : 0.03 : 0.01,
      silenceTail: !speechPresent,
      tailHold: speechPresent ? 0 : 0.72,
    }
    // Keep events separate. Extending the first interpolation window when a
    // second key lands would ask it to look farther into the future than the
    // fixed 8 ms lookahead actually contains.
    this.events.push(event)
    this.detections++
    this.refractory = this.refractorySamples
  }

  private detect(sample: number, low: number, at: number): boolean {
    const signedHigh = sample - low
    const high = Math.abs(signedHigh)
    const slope = Math.abs(high - this.previousHigh)
    this.previousHigh = high
    const crossing = signedHigh !== 0
      && this.previousSignedHigh !== 0
      && Math.sign(signedHigh) !== Math.sign(this.previousSignedHigh) ? 1 : 0
    this.crossingCount -= this.crossingRing[this.crossingIndex]
    this.crossingRing[this.crossingIndex] = crossing
    this.crossingCount += crossing
    this.crossingIndex = (this.crossingIndex + 1) % this.crossingRing.length
    this.previousSignedHigh = signedHigh
    this.fastEnvelope += (high - this.fastEnvelope) * this.fastCoef
    // Read the crest before the medium envelope learns the current impulse,
    // otherwise a click partly hides itself.
    const crest = this.fastEnvelope / Math.max(this.mediumEnvelope, ABSOLUTE_FLOOR * 0.25)
    this.mediumEnvelope += (high - this.mediumEnvelope) * this.mediumCoef

    const speechCoef = Math.abs(low) > this.speechEnvelope
      ? this.speechAttackCoef
      : this.speechReleaseCoef
    this.speechEnvelope += (Math.abs(low) - this.speechEnvelope) * speechCoef
    const speechPresent = this.speechEnvelope >= SPEECH_LEVEL
    const speechConfirmed = this.speechPresence >= this.speechConfirmationSamples

    // Compare against the reference before teaching it the current impulse. A
    // click rises in sub-milliseconds; a fricative or vowel raises the reference
    // over many samples and therefore does not repeatedly trigger the detector.
    if (this.medianCountdown <= 0) {
      this.medianRing[this.medianCursor] = this.fastEnvelope
      this.medianCursor = (this.medianCursor + 1) % this.medianRing.length
      this.medianSorted.set(this.medianRing)
      this.medianSorted.sort()
      this.medianValue = this.medianSorted[this.medianSorted.length >> 1]
      this.medianCountdown = this.medianHop
    }
    this.medianCountdown--
    const reference = Math.max(ABSOLUTE_FLOOR, this.medianValue)
    const hinted = this.keyboardArm > 0 || this.pointerArm > 0
    // The median sits at the background rather than at the recent peak, so the
    // multipliers are gentler than the ones the peak follower needed.
    const ratio = hinted ? 2.0 : speechPresent ? 2.5 : 3.0
    const slopeRatio = hinted ? 0.65 : speechPresent ? 0.65 : 0.75
    const speechSpectralContrast = !speechPresent || hinted
      || high > Math.max(ABSOLUTE_FLOOR, Math.abs(low) * 0.55)
    const broadbandSpeechTransient = !speechPresent || hinted
      || this.crossingCount / this.crossingRing.length >= SPEECH_CLICK_ZCR
    const crestLimit = hinted ? CREST_HINTED : speechPresent ? CREST_SPEECH : CREST_QUIET
    const acousticConfirmation = this.fastEnvelope > ABSOLUTE_FLOOR
      && crest > crestLimit
      && this.fastEnvelope > reference * ratio
      && slope > reference * slopeRatio
      && speechSpectralContrast
      && broadbandSpeechTransient

    if (at >= this.warmupSamples && this.refractory === 0 && acousticConfirmation) {
      const keyboard = this.keyboardArm > 0
      const pointer = !keyboard && this.pointerArm > 0
      this.addRepairEvent(at, speechConfirmed, keyboard, pointer)
      if (keyboard) this.keyboardArm = 0
      if (pointer) this.pointerArm = 0
    }

    const referenceCoef = this.fastEnvelope > this.referencePeak
      ? this.referenceAttackCoef
      : this.referenceReleaseCoef
    this.referencePeak += (this.fastEnvelope - this.referencePeak) * referenceCoef
    if (this.pointerArm > 0) this.pointerArm--
    if (this.keyboardArm > 0) this.keyboardArm--
    if (this.refractory > 0) this.refractory--

    if (speechPresent) {
      this.speechPresence = Math.min(this.speechConfirmationSamples, this.speechPresence + 1)
    } else {
      this.speechPresence = Math.max(0, this.speechPresence - 2)
    }

    // A keyboard resonance can keep the broad low-band envelope above the
    // ordinary speech threshold. Only cancel a silence tail after several
    // milliseconds of low-band-dominant evidence, not on the impact itself.
    const speechEvidence = speechPresent
      && this.speechEnvelope >= Math.max(SPEECH_LEVEL, this.fastEnvelope * 1.15)
    if (speechEvidence) {
      this.speechConfirmation = Math.min(this.speechConfirmationSamples, this.speechConfirmation + 1)
    } else {
      this.speechConfirmation = Math.max(0, this.speechConfirmation - 2)
    }
    return this.speechConfirmation >= this.speechConfirmationSamples
  }

  private repairedSample(index: number): number {
    while (this.events.length > 0 && index > this.events[0].tailEnd) this.events.shift()
    // The newest overlapping event is the impact that must win; the older
    // event may still be releasing its silent mechanical tail.
    let event: RepairEvent | undefined
    for (let i = this.events.length - 1; i >= 0; i--) {
      const candidate = this.events[i]
      if (index >= candidate.start && index <= candidate.tailEnd) {
        event = candidate
        break
      }
    }
    const raw = this.readRaw(index)
    if (!event) return raw

    if (index > event.end) {
      // A tail armed in silence can be long enough to cover a real keyboard
      // resonance. Cancel it sample-by-sample as soon as speech appears, so
      // starting a word after a key does not create an 80 ms hole.
      if (event.silenceTail && this.speechRing[this.ringIndex(index)] === 1) return raw
      const amount = (index - event.end) / Math.max(1, event.tailEnd - event.end)
      const releaseAmount = Math.max(0, (amount - event.tailHold) / Math.max(1e-6, 1 - event.tailHold))
      const release = releaseAmount * releaseAmount * (3 - 2 * releaseAmount)
      const low = this.readLow(index)
      const high = raw - low
      return low * mix(event.tailLowKeep, 1, release)
        + high * mix(event.tailHighKeep, 1, release)
    }

    if (event.silenceTail) {
      const low = this.readLow(index)
      const high = raw - low
      return low * event.lowKeep + high * event.highKeep
    }

    const before = event.start - 1
    const after = event.end + 1
    const amount = (index - event.start + 1) / (event.end - event.start + 2)
    const low = this.readLow(index)
    const high = raw - low
    const interpolatedLow = mix(this.readLow(before), this.readLow(after), amount)
    const beforeHigh = this.readRaw(before) - this.readLow(before)
    const afterHigh = this.readRaw(after) - this.readLow(after)
    const interpolatedHigh = mix(beforeHigh, afterHigh, amount)
    return mix(interpolatedLow, low, event.lowKeep)
      + mix(interpolatedHigh, high, event.highKeep)
  }

  process(input: Float32Array, output: Float32Array): void {
    if (output.length !== input.length) throw new Error('ClickSuppressorV2 buffer size mismatch')
    for (let i = 0; i < input.length; i++) {
      const sample = input[i]
      const at = this.cursor
      const low = this.lowpass(sample)
      const write = this.ringIndex(at)
      this.rawRing[write] = sample
      this.lowRing[write] = low
      const speechPresent = this.detect(sample, low, at)
      this.speechRing[write] = speechPresent ? 1 : 0

      const outputIndex = at - this.lookaheadSamples
      output[i] = outputIndex >= 0 ? this.repairedSample(outputIndex) : 0
      this.cursor++
    }
  }
}
