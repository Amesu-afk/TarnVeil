// Streaming pause protection. Evaluate decisions by the same source sample clock
// as SmartNet playout, and pass audio unchanged until every decision is known.
interface Span { start: number; end: number }
// A mouse click can make the classifier fire for two or three 10 ms frames.
// Four consecutive frames are the shortest run treated as speech without VAD;
// this keeps a click-induced burst from opening the 320 ms protection window.
const MIN_NN_SPEECH_FRAMES = 4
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
  constructor(readonly vadThreshold = .5, readonly traceDeadlines = false,
    readonly knownNegativeLookahead = false, readonly invariantDecisions = false) {}
  reset(): void {
    this.spans = []; this.vadIndex = this.nnIndex = -1
    this.nnSpeechRun = 0
    this.previousSpeech = false; this.failure = null
    this.vadFailure = null; this.vadState = 'pending'
    this.renderedSamples = this.attenuatedSamples = this.unknownSamples = this.fallbackSamples = 0
    this.deadlineMisses = []; this.unknownVadOnly = this.unknownNnOnly = this.unknownBoth = 0
    this.invariantZeroSamples = this.protectedUnitySamples = 0
  }

  /** Resume after a VAD queue overflow without touching the main SmartNet path. */
  reconnectVad(): void {
    this.vadIndex = -1
    this.vadFailure = null
    this.vadState = 'pending'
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
    if (probability >= this.vadThreshold) this.add(sequence * 1536, (sequence + 1) * 1536 + 15360)
    return true
  }
  observeSmartNet(probability: number, sequence: number): boolean {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1 || sequence !== this.nnIndex + 1) {
      this.fail('nn-sequence'); return false
    }
    this.nnIndex = sequence
    const speech = probability >= .1
    this.nnSpeechRun = speech ? this.nnSpeechRun + 1 : 0
    if (speech && this.nnSpeechRun >= MIN_NN_SPEECH_FRAMES) {
      this.add((sequence - (MIN_NN_SPEECH_FRAMES - 1)) * 480 - 512, sequence * 480 + 448 + 15360)
    }
    this.previousSpeech = speech
    return true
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
      if (fallback || this.failure) { output[i] = input[i]; this.fallbackSamples++; if (unknownOutput) unknownOutput[i] = 2; continue }
      const gain = this.gainAt(sample)
      if (this.invariantDecisions && !this.ready(sample)) {
        // Future observations only ADD protection; an existing unity interval
        // cannot become attenuated. No future classification is needed here.
        if (gain === 1) { output[i] = input[i]; this.protectedUnitySamples++; continue }
        // Exact digital zero is invariant under every possible future gain.
        // Flag3 retains the fact that classification evidence is still late;
        // this is not evidence that the Worker met its deadline.
        if (input[i] === 0) {
          output[i] = input[i]; this.invariantZeroSamples++
          if (unknownOutput) unknownOutput[i] = 3
          continue
        }
      }
      if (!this.ready(sample)) {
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
      if (gainOutput) gainOutput[i] = gain
      output[i] = input[i] * gain
      if (gain < 1) this.attenuatedSamples++
    }
    // Retain only still-relevant past protection, never future spans.
    const end = sourceStart + input.length
    if (unknownCount && this.deadlineMisses.length < 512) this.deadlineMisses.push({
      start: firstUnknown, samples: unknownCount, vadReadyThrough, nnReadyThrough,
    })
    while (this.spans.length && this.spans[0].end + 240 < end) this.spans.shift()
  }
  stats(): Record<string, unknown> {
    return { renderedSamples: this.renderedSamples, attenuatedSamples: this.attenuatedSamples,
      unknownSamples: this.unknownSamples, fallbackSamples: this.fallbackSamples,
      vadThrough: (this.vadIndex + 1) * 1536, nnThrough: (this.nnIndex + 1) * 480,
      retainedSpans: this.spans.length, failure: this.failure,
      vadState: this.vadState, vadFailure: this.vadFailure,
      ...(this.invariantDecisions ? {invariantZeroSamples: this.invariantZeroSamples,
        protectedUnitySamples: this.protectedUnitySamples} : {}),
      ...(this.traceDeadlines ? {deadlineTrace: {unknownVadOnly: this.unknownVadOnly,
        unknownNnOnly: this.unknownNnOnly, unknownBoth: this.unknownBoth,
        misses: this.deadlineMisses}} : {}) }
  }
}
