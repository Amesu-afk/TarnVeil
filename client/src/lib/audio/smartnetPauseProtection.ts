// Streaming pause protection. Evaluate decisions by the same source sample clock
// as SmartNet playout, and pass audio unchanged until every decision is known.
interface Span { start: number; end: number }
// A mouse click can make the classifier fire for two or three 10 ms frames.
// Four consecutive frames are the shortest run treated as speech without VAD;
// this keeps a click-induced burst from opening the 320 ms protection window.
const MIN_NN_SPEECH_FRAMES = 4
// Deepening is deliberately slower than the 5 ms speech fades: a room does not
// need to become silent in one block. Releasing earlier keeps a returning voice
// from landing on top of a deep envelope.
const DEEP_ATTACK_COEFF = 1 - Math.exp(-1 / (0.030 * 48_000))
const DEEP_RELEASE_COEFF = 1 - Math.exp(-1 / (0.012 * 48_000))
// The speech span already ramps 5 ms before its first sample. Finish the deep
// release inside that lead-in so word onsets are never multiplied twice.
const DEEP_SPEECH_GUARD = 480

/**
 * Optional deeper attenuation for pauses where BOTH the SmartNet speech head
 * and the Silero classifier agree there is no speech. The default product
 * profile keeps the historical 18 dB floor: a single conservative gate that
 * cannot cut quiet speech. The deep profile is opt-in because it trades some
 * of that safety for a much quieter room.
 */
export interface SmartNetDeepPauseOptions {
  /** Attenuation in a confident pause, dB. Defaults to 30; 18 disables deepening. */
  floorDb?: number
  /** Consecutive silent classifier frames before the deep floor engages. Defaults to 6. */
  afterFrames?: number
  /** Extra attenuation below lowShelfHz in a confident pause, dB. Defaults to 6. */
  lowShelfDb?: number
  /** Corner of the low shelf, Hz. Defaults to 500. */
  lowShelfHz?: number
}

export type SmartNetVadStatus = 'pending' | 'active' | 'unavailable'
export class SmartNetPauseProtection {
  private spans: Span[] = []
  private vadIndex = -1
  private nnIndex = -1
  private nnSpeechRun = 0
  private previousSpeech = false
  // NN/gate failure is fatal for attenuation: without model evidence the gate
  // cannot safely distinguish speech from a pause. VAD failure is not: the
  // auxiliary head alone can keep the gate working.
  private failure: string | null = null
  private vadFailure: string | null = null
  private vadState: SmartNetVadStatus = 'pending'
  readonly floor = 10 ** (-18 / 20)
  renderedSamples = 0
  attenuatedSamples = 0
  unknownSamples = 0
  fallbackSamples = 0
  private deadlineMisses: {start: number; samples: number; vadReadyThrough: number; nnReadyThrough: number}[] = []
  private unknownVadOnly = 0
  private unknownNnOnly = 0
  private unknownBoth = 0
  private invariantZeroSamples = 0
  private protectedUnitySamples = 0
  // Deep profile state. The ring sizes are generous compared with afterFrames;
  // a broken sequence fails the gate anyway, so they never wrap ambiguously.
  private readonly deepEnabled: boolean
  private readonly deepFloor: number
  private readonly deepRatio: number
  private readonly deepAfterFrames: number
  private readonly lowShelfDb: number
  private readonly lowShelfHz: number
  private readonly lowShelfGain: number
  private readonly shelfCoeff: number
  private readonly nnProbabilities = new Float64Array(64)
  private readonly vadProbabilities = new Float64Array(64)
  private nnProbabilityCount = 0
  private vadProbabilityCount = 0
  private deepSpans: Span[] = []
  private deepActive = false
  private deepAmount = 0
  private shelfLowpass = 0
  private deepSamples = 0
  private shelfSamples = 0
  constructor(readonly vadThreshold = .5, readonly traceDeadlines = false,
    readonly knownNegativeLookahead = false, readonly invariantDecisions = false,
    deep?: SmartNetDeepPauseOptions) {
    const floorDb = Math.max(18, Math.min(48, deep?.floorDb ?? 30))
    const afterFrames = Math.max(2, Math.min(50, Math.round(deep?.afterFrames ?? 6)))
    this.lowShelfDb = Math.max(0, Math.min(18, deep?.lowShelfDb ?? 6))
    this.lowShelfHz = Math.max(80, Math.min(4_000, deep?.lowShelfHz ?? 500))
    this.deepEnabled = deep !== undefined && (floorDb > 18 || this.lowShelfDb > 0)
    this.deepFloor = 10 ** (-floorDb / 20)
    // Relative to the 18 dB base so the two envelopes compose without a jump.
    this.deepRatio = this.deepFloor / this.floor
    this.deepAfterFrames = afterFrames
    this.lowShelfGain = 10 ** (-this.lowShelfDb / 20)
    // One-pole shelf corner. The gate only ever runs at 48 kHz, like the model.
    this.shelfCoeff = 1 - Math.exp(-2 * Math.PI * this.lowShelfHz / 48_000)
  }
  reset(): void {
    this.spans = []; this.vadIndex = this.nnIndex = -1
    this.nnSpeechRun = 0
    this.previousSpeech = false; this.failure = null
    this.vadFailure = null; this.vadState = 'pending'
    this.renderedSamples = this.attenuatedSamples = this.unknownSamples = this.fallbackSamples = 0
    this.deadlineMisses = []; this.unknownVadOnly = this.unknownNnOnly = this.unknownBoth = 0
    this.invariantZeroSamples = this.protectedUnitySamples = 0
    this.nnProbabilityCount = this.vadProbabilityCount = 0
    this.deepSpans = []; this.deepActive = false
    this.deepAmount = this.shelfLowpass = 0
    this.deepSamples = this.shelfSamples = 0
  }

  /** Resume after a VAD queue overflow without touching the main SmartNet path. */
  reconnectVad(): void {
    this.vadIndex = -1
    this.vadFailure = null
    this.vadState = 'pending'
    this.vadProbabilityCount = 0
    this.endDeep()
    // Only the classifier is resynchronised. A broken model sequence must stay
    // fail-open; do not resume attenuation on partial model evidence.
    if (!this.failure?.startsWith('nn-')) this.failure = null
    // Keep model-derived spans: the classifier is being resynchronised, not the
    // model. They expire by source clock as usual.
  }

  /** VAD is an optional second opinion; losing it must not disable the gate. */
  vadUnavailable(reason: string): void {
    this.vadFailure ??= reason
    this.vadState = 'unavailable'
    // Deep attenuation requires both opinions. Without VAD the gate returns to
    // the proven 18 dB floor rather than guessing.
    this.endDeep()
  }

  get vadStatus(): SmartNetVadStatus { return this.vadState }
  get vadFailureReason(): string | null { return this.vadFailure }
  fail(reason: string): void { this.failure ??= reason }
  get failed(): string | null { return this.failure }
  private add(start: number, end: number): void {
    start = Math.max(0, start)
    const combined: Span[] = []
    let inserted = false
    for (const span of this.spans) {
      if (span.end < start) combined.push(span)
      else if (end < span.start) {
        if (!inserted) { combined.push({ start, end }); inserted = true }
        combined.push(span)
      } else { start = Math.min(start, span.start); end = Math.max(end, span.end) }
    }
    if (!inserted) combined.push({ start, end })
    this.spans = combined
  }
  observeVad(probability: number, sequence: number): boolean {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1 || sequence !== this.vadIndex + 1) {
      this.vadUnavailable('vad-sequence'); return false
    }
    this.vadState = 'active'
    this.vadFailure = null
    this.vadIndex = sequence
    this.vadProbabilities[sequence % this.vadProbabilities.length] = probability
    this.vadProbabilityCount++
    if (probability >= this.vadThreshold) {
      const start = sequence * 1536
      this.add(start, (sequence + 1) * 1536 + 15360)
      this.endDeep(start - 240)
    }
    // A late VAD result can still complete the agreement for the current
    // classifier frame. Deepening never reaches samples that have been
    // rendered already, so engaging here only affects the future.
    if (this.deepEnabled && this.nnIndex >= 0) this.updateDeep(this.nnIndex)
    return true
  }
  observeSmartNet(probability: number, sequence: number): boolean {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1 || sequence !== this.nnIndex + 1) {
      this.fail('nn-sequence'); return false
    }
    this.nnIndex = sequence
    this.nnProbabilities[sequence % this.nnProbabilities.length] = probability
    this.nnProbabilityCount++
    const speech = probability >= .1
    this.nnSpeechRun = speech ? this.nnSpeechRun + 1 : 0
    if (speech && this.nnSpeechRun >= MIN_NN_SPEECH_FRAMES) {
      const start = (sequence - (MIN_NN_SPEECH_FRAMES - 1)) * 480 - 512
      this.add(start, sequence * 480 + 448 + 15360)
      this.endDeep(start - 240)
    }
    this.previousSpeech = speech
    if (this.deepEnabled) this.updateDeep(sequence)
    return true
  }

  /** Last classifier probability for a sequence, or NaN when it was not observed. */
  private nnProbability(sequence: number): number {
    if (sequence < 0 || sequence >= this.nnProbabilityCount) return NaN
    return this.nnProbabilities[sequence % this.nnProbabilities.length]
  }

  private vadProbability(sequence: number): number {
    if (sequence < 0 || sequence >= this.vadProbabilityCount) return NaN
    return this.vadProbabilities[sequence % this.vadProbabilities.length]
  }

  /**
   * Engage or extend the deep floor only when every participating frame is
   * negative: the classifier's own speech head and the Silero VAD, covering
   * the same source range. One positive frame returns the gate to 18 dB.
   */
  private updateDeep(sequence: number): void {
    if (!this.deepEnabled || this.failure || this.vadState !== 'active') { this.endDeep(); return }
    if (sequence < this.deepAfterFrames - 1) { this.endDeep(); return }
    for (let at = sequence - this.deepAfterFrames + 1; at <= sequence; at++) {
      if (!(this.nnProbability(at) < .1)) { this.endDeep(); return }
    }
    const firstSample = (sequence - this.deepAfterFrames + 1) * 480 - 512
    const lastSample = sequence * 480 + 448
    const firstVad = Math.floor(Math.max(0, firstSample) / 1536)
    const lastVad = Math.floor(Math.max(0, lastSample - 1) / 1536)
    for (let at = firstVad; at <= lastVad; at++) {
      if (!(this.vadProbability(at) < this.vadThreshold)) { this.endDeep(); return }
    }
    // Samples before the end of the current classifier frame may already be
    // rendered. Deep attenuation starts at the first sample that is still
    // ahead of the evidence, never retroactively.
    const start = sequence * 480 + 448
    if (!this.deepActive) {
      this.deepActive = true
      this.deepSpans.push({ start, end: start })
    }
    const last = this.deepSpans[this.deepSpans.length - 1]
    last.end = Math.max(last.end, start)
  }

  private endDeep(at = Number.MAX_SAFE_INTEGER): void {
    if (!this.deepActive) return
    this.deepActive = false
    const last = this.deepSpans[this.deepSpans.length - 1]
    if (last) last.end = Math.max(last.start, Math.min(last.end, at))
  }

  private inDeep(sample: number): boolean {
    for (const span of this.deepSpans) {
      if (span.end <= sample) continue
      if (span.start > sample) return false
      return true
    }
    return false
  }

  /** Envelope a sample would get without the deep stage; used by tests and diagnostics. */
  deepGainAt(sample: number): number {
    const base = this.gainAt(sample)
    if (!this.deepEnabled || base >= 1 || !this.inDeep(sample)) return base
    return this.deepFloor
  }
  ready(sample: number): boolean {
    if (this.failure) return false
    if (sample >= this.nnReadyThrough()) return false
    // While VAD is pending or active it is part of the decision. Once it is
    // unavailable, the auxiliary SmartNet head is the only speech evidence.
    if (this.vadState !== 'unavailable' && sample >= (this.vadIndex + 1) * 1536 - 240) return false
    return true
  }
  private nnReadyThrough(): number {
    // Two adjacent positive NN frames are required to add a speech span.
    // After a known negative, the very next frame cannot complete a pair.
    // The earliest future pair therefore starts one hop later. This changes
    // causal readiness only; the frozen gain envelope and speech spans stay exact.
    const extraHop = this.knownNegativeLookahead && !this.previousSpeech ? 1 : 0
    return (this.nnIndex + extraHop) * 480 - 512 - 240
  }
  // Deterministic envelope evaluation. Realtime callers must use render(), which
  // also checks causal readiness and preserves voice on missing/late evidence.
  gainAt(sample: number): number {
    let gain = this.floor
    for (const span of this.spans) {
      const lo = Math.max(0, span.start - 240)
      if (sample < lo) break
      if (sample >= span.end + 240) continue
      if (sample >= span.start && sample < span.end) return 1
      if (sample < span.start) gain = Math.max(gain, this.floor + (1 - this.floor) * (sample - lo) / (span.start - lo))
      else gain = Math.max(gain, 1 + (this.floor - 1) * (sample - span.end) / 240)
    }
    return gain
  }
  render(input: Float32Array, output: Float32Array, sourceStart: number, fallback = false,
    gainOutput?: Float32Array, unknownOutput?: Float32Array): void {
    let firstUnknown = -1, unknownCount = 0
    const vadReadyThrough = (this.vadIndex + 1) * 1536 - 240
    const nnReadyThrough = this.nnReadyThrough()
    for (let i = 0; i < input.length; i++) {
      const sample = sourceStart + i
      if (gainOutput) gainOutput[i] = 1
      if (unknownOutput) unknownOutput[i] = 0
      if (sample < 0) { output[i] = input[i]; continue }
      this.renderedSamples++
      if (fallback || this.failure) {
        this.deepAmount = 0
        output[i] = input[i]; this.fallbackSamples++; if (unknownOutput) unknownOutput[i] = 2; continue
      }
      const baseGain = this.gainAt(sample)
      if (this.invariantDecisions && !this.ready(sample)) {
        // Future observations only ADD protection; an existing unity interval
        // cannot become attenuated. No future classification is needed here.
        if (baseGain === 1) { this.deepAmount = 0; output[i] = input[i]; this.protectedUnitySamples++; continue }
        // Exact digital zero is invariant under every possible future gain.
        // Flag3 retains the fact that classification evidence is still late;
        // this is not evidence that the Worker met its deadline.
        if (input[i] === 0) {
          this.deepAmount = 0
          output[i] = input[i]; this.invariantZeroSamples++
          if (unknownOutput) unknownOutput[i] = 3
          continue
        }
      }
      if (!this.ready(sample)) {
        this.deepAmount = 0
        output[i] = input[i]; this.unknownSamples++; if (unknownOutput) unknownOutput[i] = 1
        if (this.traceDeadlines) {
          if (firstUnknown < 0) firstUnknown = sample
          unknownCount++
          if (sample >= vadReadyThrough && sample >= nnReadyThrough) this.unknownBoth++
          else if (sample >= vadReadyThrough) this.unknownVadOnly++
          else this.unknownNnOnly++
        }
        continue
      }
      let gain = baseGain
      if (this.deepEnabled) {
        const deepHere = baseGain < 1
          && !this.speechWithin(sample, DEEP_SPEECH_GUARD)
          && this.inDeep(sample)
        if (baseGain >= 1) {
          // Unity is the one interval the deep stage must never touch. The
          // speech guard above makes this a formality rather than a step.
          this.deepAmount = 0
        } else {
          const target = deepHere ? 1 : 0
          const coefficient = target > this.deepAmount ? DEEP_ATTACK_COEFF : DEEP_RELEASE_COEFF
          this.deepAmount += (target - this.deepAmount) * coefficient
          if (this.deepAmount < 1e-5) this.deepAmount = 0
        }
        this.shelfLowpass += this.shelfCoeff * (input[i] - this.shelfLowpass)
        if (this.deepAmount > 0) {
          gain = baseGain * (1 - this.deepAmount * (1 - this.deepRatio))
          if (this.lowShelfDb > 0) {
            // Low-shelf blend of the already attenuated signal: deepAmount
            // closes the shelf together with the floor, so no extra state can
            // leak into protected speech.
            output[i] = gain * (input[i] - this.shelfLowpass * (1 - this.lowShelfGain) * this.deepAmount)
          } else {
            output[i] = input[i] * gain
          }
          this.deepSamples++
          if (this.lowShelfDb > 0) this.shelfSamples++
        } else {
          output[i] = input[i] * gain
        }
      } else {
        output[i] = input[i] * gain
      }
      if (gainOutput) gainOutput[i] = gain
      if (gain < 1) this.attenuatedSamples++
    }
    // Retain only still-relevant past protection, never future spans.
    const end = sourceStart + input.length
    if (unknownCount && this.deadlineMisses.length < 512) this.deadlineMisses.push({
      start: firstUnknown, samples: unknownCount, vadReadyThrough, nnReadyThrough,
    })
    while (this.spans.length && this.spans[0].end + 240 < end) this.spans.shift()
    while (this.deepSpans.length && this.deepSpans[0].end + 240 < end) this.deepSpans.shift()
  }

  private speechWithin(sample: number, ahead: number): boolean {
    for (const span of this.spans) {
      if (span.end + 240 <= sample) continue
      if (span.start - 240 > sample + ahead) return false
      return true
    }
    return false
  }
  stats(): Record<string, unknown> {
    return { renderedSamples: this.renderedSamples, attenuatedSamples: this.attenuatedSamples,
      unknownSamples: this.unknownSamples, fallbackSamples: this.fallbackSamples,
      vadThrough: (this.vadIndex + 1) * 1536, nnThrough: (this.nnIndex + 1) * 480,
      retainedSpans: this.spans.length, failure: this.failure,
      vadState: this.vadState, vadFailure: this.vadFailure,
      ...(this.invariantDecisions ? {invariantZeroSamples: this.invariantZeroSamples,
        protectedUnitySamples: this.protectedUnitySamples} : {}),
      ...(this.deepEnabled ? {deepSamples: this.deepSamples, shelfSamples: this.shelfSamples,
        deepSpans: this.deepSpans.length, deepFloorDb: -20 * Math.log10(this.deepFloor),
        lowShelfDb: this.lowShelfDb, lowShelfHz: this.lowShelfHz} : {}),
      ...(this.traceDeadlines ? {deadlineTrace: {unknownVadOnly: this.unknownVadOnly,
        unknownNnOnly: this.unknownNnOnly, unknownBoth: this.unknownBoth,
        misses: this.deadlineMisses}} : {}) }
  }
}
