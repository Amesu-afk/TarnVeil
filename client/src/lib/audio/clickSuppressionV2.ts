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
// Пороги, по которым кандидат проходит или не проходит акустическую проверку. Раньше
// три из них стояли числами прямо в выражении, и перебрать их было нельзя, не трогая
// логику. Значения не изменены — вынесены как есть, чтобы их можно было мерить.
const RATIO_HINTED = 2.0
const RATIO_SPEECH = 2.5
const RATIO_QUIET = 3.0
const SLOPE_HINTED = 0.65
const SLOPE_SPEECH = 0.65
const SLOPE_QUIET = 0.75
const SPEECH_CONTRAST = 0.55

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
// The conservative A/B mode must protect conversational speech recorded below
// the production detector's absolute threshold. Sweeping 0.004..0.0015 through
// the exact owner-recording corpus found 0.003 to be the last point before quiet
// mouse repairs in pauses collapse; production `full` deliberately keeps 0.006.
const QUIET_ONLY_SPEECH_LEVEL = 0.003
const ABSOLUTE_FLOOR = 0.0012
const POINTER_ARM_MS = 70
const KEYBOARD_ARM_MS = 70
const PRE_ROLL_MS = 1.2
// A repair that runs in silence starts this much further ahead of the event.
//
// The acoustic detector places its own repairs to the sample, so it needs almost
// no pre-roll. A trusted event does not: it fires when a message from the main
// thread arrives, and the click it stands for sits somewhere else entirely in
// the stream, because the capture buffer holds the audio back while the event
// travels ahead of it. Sweeping that offset offline, the repair removed 36.6 dB
// of the click anywhere from thirty-one milliseconds early to one and a fifth
// late, and 0.0 dB outside - a cliff, not a slope, and the late side of it was
// the pre-roll alone.
//
// Pre-roll cannot exceed the lookahead: samples older than that have already
// left. Seven and a half is what fits, and it widens the late tolerance from one
// millisecond to eight. In silence it costs nothing, since the branch it feeds
// only scales what is already there.
const SILENT_PRE_ROLL_MS = 7.5
const POINTER_REPAIR_MS = 6.4
const KEYBOARD_REPAIR_MS = 6.4
const ACOUSTIC_REPAIR_MS = 5.6
const SILENT_KEYBOARD_TAIL_MS = 80
// A mouse in a quiet room used to get eight milliseconds here against the
// keyboard's eighty. Sweeping the window offline against a real recording, a
// repair that closed twelve milliseconds after the event left part of the ring
// behind while thirty caught it; sixty gained nothing further and only exposed
// more of the signal. With the pre-roll and the repair body that puts the total
// at about thirty-one milliseconds.
const SILENT_POINTER_TAIL_MS = 24
const SILENT_ACOUSTIC_TAIL_MS = 6
const SPEECH_POINTER_TAIL_MS = 5
const SPEECH_ACOUSTIC_TAIL_MS = 1
const REFRACTORY_MS = 7
const WARMUP_MS = 50
// Eight milliseconds of pre-roll is a wider net than one, but it is still a net
// thrown at a guess, and the guess is the capture latency of a machine we know
// nothing about. So it is measured instead of assumed.
//
// A click loud enough to clear the acoustic test states both facts at once: the
// event arrived at one sample, the click was really at another. The distance
// between them belongs to the audio path, not to the click, so the median of the
// last few places the repairs that the acoustics cannot place for themselves. It
// begins at zero, which is exactly the behaviour before any of this existed, and
// only sharpens once the microphone has heard something it can be sure of.
const LAG_HISTORY = 9
const LAG_CONFIDENT_AFTER = 3
const ZCR_WINDOW_MS = 1
const SPEECH_CLICK_ZCR = 0.28
// The model is not equally blind at every level - it is blind at one end: the
// deepest mask it puts on a click is 0.504 at -45 dBFS against 0.052 at -10, so a
// loud click is the case it already handles. Standing the repair down above a
// level was tried on the strength of that and is not here, twice over. It moved
// nothing measurable on the recording it was aimed at, and it switched off the
// keyboard suppression this file exists for, since a keystroke in a quiet room is
// exactly a loud click in silence. What separates the two cases is rate, below.

// A repair is meant to be an event, not a process.
//
// Loud dense typing reads as speech to every test here - its low band sits far
// above the speech threshold and stays there between keystrokes - so it takes the
// interpolating branch, which fabricates waveform to protect a voice that is not
// there. The model handles that recording perfectly on its own, and the fabricated
// version it does not. Level cannot separate the two cases, because a ceiling low
// enough to catch typing would switch the repair off during ordinary speech.
//
// Rate can. Counted over the four real recordings, a mouse in a quiet room fires
// six or seven times a second and the loud typing twenty-six. Past a ceiling in
// between, the suppressor stands down and lets the model have the signal whole.
const REPAIR_RATE_WINDOW_MS = 1_000
const REPAIR_RATE_LIMIT = 15

// Over speech, ducking instead of rebuilding was tried here and is not kept.
//
// The idea is sound on its face: the interpolating repair below fabricates a
// waveform, and on loud dense typing the model behind it disbelieves the result -
// it alone leaves one block within 44 dB of the peak where the repair left eight.
// A duck took that to three and cost two decibels less on the peak of clean speech.
//
// Three things stopped it. Over speech it bought nothing at all: 3/12, 6/24 and
// 18/24 dB scored the same to the decimal, as did stretching the window from five
// milliseconds to thirty, because what is left there is not inside the window - see
// the floor described below. It was not deep enough to count as a repair on a
// steady stream of keystrokes. And the high band it ducks carries the voice too, so
// on a click over speech the ducked output stood further from clean speech than the
// untouched input did - which is to say it did harm where it did no good. All three
// are caught by the tests in this file and by none of the offline measurements.
//
// 2026-08-22: то же самое, но по полосам и с плавным возвратом — тоже не оставлено,
// и на этот раз забраковано УХОМ, а не цифрами.
//
// Повод был серьёзный: модель поверх речи упирается в 7 дБ, и это измерено пятнадцатью
// способами — данными (дважды), целью (дважды), размером, шестью механизмами, структурой
// памяти, структурой свёрток, разрешением анализа (три точки), порогами детектора.
// Дак этому потолку не подчиняется, потому что работает в отсчётах, а не в маске.
//
// Точку выбирал владелец на слух из пяти наборов вариантов: выше 3 кГц полное молчание
// 40 мс, полоса 2–3 кГц придержана на 12 дБ, плавный возврат 110 мс, открытие на 15 мс
// раньше события. Прототип на точных позициях нажатий уводил остаток щелчка с −29.9 до
// −42.1 dBFS ценой SI-SDR речи 18.2 → 13.3.
//
// Что выяснилось при переносе в этот файл — три вещи, каждая стоила своей ошибки:
//   1. Событие взводило И дак, И акустический ремонт. Связывать их нельзя: подсказка
//      ослабляет пороги, ремонт начинает чинить речь. Развязка дала −22.9 → −38.7.
//   2. Каузальный однополюсный каскад протекает низами в гасимую полосу на −40.2 dBFS
//      против −65.0 у фильтра с нулевой фазой. Гася такую полосу, убираешь сдвинутую
//      копию низов голоса: 8.2 против 13.9 SI-SDR. Лечится линейно-фазовым КИХ, у
//      которого разложение точное, ценой 31 отсчёта задержки.
//   3. Порядок (дак до ремонта или после) НЕ влияет: −35.1 против −35.3. Гипотеза была
//      моя, проверена, отброшена.
//
// Итог: боевая версия дала +5.2 дБ по щелчку вместо +12.2 у прототипа, и почему —
// осталось невыясненным. А на слух владелец сказал: «некоторые звуки проглатываются,
// а без дака голос лучше». Пять децибел по клаве этого не окупают.
//
// Вывод, который стоит помнить: приём убирает щелчок ровно в той мере, в какой согласны
// терять речь. Оракул, глушащий по НАСТОЯЩЕЙ огибающей щелчка и ровно настолько,
// насколько тот преобладает над голосом, даёт 0.3–0.5 дБ. То есть аккуратный дак
// бесполезен, а работает только грубый — вместе с голосом.

// A ducker above 8 kHz, held 30 ms inside a window opened by a trusted event, was
// built here and removed again. Offline, against the model with no repair in front
// of it, it looked strong: the ninety-ninth percentile of the residue 9.7 to
// 12.5 dB down and the count of audible blocks halved. Run from this file over the
// same recordings and scored through the model, it added nothing the repair above
// had not already taken - identical counts on two recordings, slightly worse on
// the other two. The offline study had measured it against a bare model, and the
// client is not a bare model. Do not rebuild it without first removing what is
// already doing that work.
//
// One constant from it is worth keeping if it is ever revisited: hold 30 ms, not
// the 60 an earlier note recommended. They suppress the same, and at 125 clicks in
// twenty seconds a 60 ms window is open almost continuously, which costs 11 dB
// more on the voice for nothing.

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

export type ClickSuppressionV2Mode = 'full' | 'quiet-only'

export interface ClickSuppressorV2Options {
  /**
   * `full` preserves the production behaviour. `quiet-only` is an experimental
   * evaluation mode: it keeps repairs in pauses but consumes confirmed acoustic
   * events without touching samples once low-band speech has been stable for 3 ms.
   */
  mode?: ClickSuppressionV2Mode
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
  private readonly mode: ClickSuppressionV2Mode
  private readonly crossover: number
  private readonly fastCoef: number
  private readonly mediumCoef: number
  private readonly referenceAttackCoef: number
  private readonly referenceReleaseCoef: number
  private readonly speechAttackCoef: number
  private readonly speechReleaseCoef: number
  private readonly speechLevel: number
  private readonly lookaheadSamples: number
  private readonly preRollSamples: number
  private readonly silentPreRollSamples: number
  private readonly pointerRepairSamples: number
  private readonly keyboardRepairSamples: number
  private readonly acousticRepairSamples: number
  private readonly pointerArmSamples: number
  private readonly keyboardArmSamples: number
  private readonly refractorySamples: number
  private readonly warmupSamples: number
  private readonly speechConfirmationSamples: number
  private readonly repairRateDecay: number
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
  private pointerHintAt = -1
  private keyboardHintAt = -1
  private pointerTrusted = false
  private keyboardTrusted = false
  private readonly lagHistory = new Int32Array(LAG_HISTORY)
  private readonly lagSorted = new Int32Array(LAG_HISTORY)
  private lagCursor = 0
  private lagCount = 0
  private lagSamples = 0
  // The same figure in milliseconds, for whoever is watching. It is the one
  // number here that cannot be reasoned out from the code - it belongs to the
  // machine's capture path - so it is carried out rather than kept private.
  measuredLagMs = 0
  private refractory = 0
  private repairRate = 0
  private speechPresence = 0
  private speechConfirmation = 0
  private events: RepairEvent[] = []
  detections = 0
  skippedDuringSpeech = 0

  constructor(sampleRate: number, options: ClickSuppressorV2Options = {}) {
    this.sampleRate = sampleRate
    this.mode = options.mode ?? 'full'
    this.crossover = 1 - Math.exp((-2 * Math.PI * CROSSOVER_HZ) / sampleRate)
    this.fastCoef = onePole(FAST_MS, sampleRate)
    this.mediumCoef = onePole(MEDIUM_MS, sampleRate)
    this.referenceAttackCoef = onePole(REFERENCE_ATTACK_MS, sampleRate)
    this.referenceReleaseCoef = onePole(REFERENCE_RELEASE_MS, sampleRate)
    this.speechAttackCoef = onePole(SPEECH_ATTACK_MS, sampleRate)
    this.speechReleaseCoef = onePole(SPEECH_RELEASE_MS, sampleRate)
    this.speechLevel = this.mode === 'quiet-only'
      ? QUIET_ONLY_SPEECH_LEVEL
      : SPEECH_LEVEL
    this.lookaheadSamples = samples(CLICK_V2_LOOKAHEAD_MS, sampleRate)
    this.preRollSamples = samples(PRE_ROLL_MS, sampleRate)
    this.silentPreRollSamples = Math.min(
      samples(SILENT_PRE_ROLL_MS, sampleRate),
      this.lookaheadSamples,
    )
    this.pointerRepairSamples = samples(POINTER_REPAIR_MS, sampleRate)
    this.keyboardRepairSamples = samples(KEYBOARD_REPAIR_MS, sampleRate)
    this.acousticRepairSamples = samples(ACOUSTIC_REPAIR_MS, sampleRate)
    this.pointerArmSamples = samples(POINTER_ARM_MS, sampleRate)
    this.keyboardArmSamples = samples(KEYBOARD_ARM_MS, sampleRate)
    this.refractorySamples = samples(REFRACTORY_MS, sampleRate)
    this.warmupSamples = samples(WARMUP_MS, sampleRate)
    this.speechConfirmationSamples = samples(3, sampleRate)
    this.repairRateDecay = onePole(REPAIR_RATE_WINDOW_MS, sampleRate)
    // The interpolating branch reads one sample past the end of the repair, and
    // it reads it at the moment the output reaches the start of that repair. So
    // the whole window plus its pre-roll has to fit inside the lookahead, or the
    // read lands on a slot the ring has not written yet and returns the previous
    // pass through the buffer as though it were audio. Nothing about that failure
    // is loud: it sounds like a slightly wrong repair, and every test still
    // passes. Stated here so that raising a constant fails at construction.
    if (this.keyboardRepairSamples + this.preRollSamples + 1 > this.lookaheadSamples) {
      throw new Error('ClickSuppressorV2: repair window exceeds lookahead')
    }
    const longestPreRoll = Math.max(this.preRollSamples, this.silentPreRollSamples)
    const capacity = this.lookaheadSamples + this.keyboardRepairSamples + longestPreRoll + 16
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
    this.pointerHintAt = -1
    this.keyboardHintAt = -1
    this.pointerTrusted = false
    this.keyboardTrusted = false
    // The measured lag survives a reset: the node is reused between captures on
    // the same machine, and the capture path is a property of that machine, not
    // of the conversation. Only relearn it if the audio graph itself changes.
    this.refractory = 0
    this.repairRate = 0
    this.speechPresence = 0
    this.speechConfirmation = 0
    this.events = []
    this.detections = 0
    this.skippedDuringSpeech = 0
  }

  // UI events never attenuate audio by themselves. They only lower the acoustic
  // confirmation threshold for a short period, so a silent key cannot punch a
  // hole into a word and event timing never records the key or pointer contents.
  hintInputNoise(kind: InputNoiseKind = 'pointer'): void {
    if (kind === 'keyboard') {
      this.keyboardArm = Math.max(this.keyboardArm, this.keyboardArmSamples)
      this.keyboardHintAt = this.cursor
      this.keyboardTrusted = false
    } else {
      this.pointerArm = Math.max(this.pointerArm, this.pointerArmSamples)
      this.pointerHintAt = this.cursor
      this.pointerTrusted = false
    }
  }

  // The distance between a trusted event and the click it announced, learned from
  // the clicks loud enough for the microphone to settle the question by itself.
  private recordLag(distance: number): void {
    if (distance < 0 || distance > this.pointerArmSamples) return
    this.lagHistory[this.lagCursor] = distance
    this.lagCursor = (this.lagCursor + 1) % LAG_HISTORY
    this.lagCount = Math.min(LAG_HISTORY, this.lagCount + 1)
    if (this.lagCount < LAG_CONFIDENT_AFTER) return
    // A median, not a mean: one event delayed by a stalled main thread should
    // move the estimate by nothing at all.
    this.lagSorted.set(this.lagHistory.subarray(0, this.lagCount))
    const window = this.lagSorted.subarray(0, this.lagCount)
    window.sort()
    this.lagSamples = window[this.lagCount >> 1]
    this.measuredLagMs = (this.lagSamples / this.sampleRate) * 1000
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
    // Only the silent branch gets the wide pre-roll. The interpolating one has to
    // stay inside the lookahead, and it is the branch that touches a voice.
    const preRoll = speechPresent ? this.preRollSamples : this.silentPreRollSamples
    const event: RepairEvent = {
      start: at - preRoll,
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
    this.repairRate += 1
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
    const speechPresent = this.speechEnvelope >= this.speechLevel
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
    const ratio = hinted ? RATIO_HINTED : speechPresent ? RATIO_SPEECH : RATIO_QUIET
    const slopeRatio = hinted ? SLOPE_HINTED : speechPresent ? SLOPE_SPEECH : SLOPE_QUIET
    const speechSpectralContrast = !speechPresent || hinted
      || high > Math.max(ABSOLUTE_FLOOR, Math.abs(low) * SPEECH_CONTRAST)
    const broadbandSpeechTransient = !speechPresent || hinted
      || this.crossingCount / this.crossingRing.length >= SPEECH_CLICK_ZCR
    const crestLimit = hinted ? CREST_HINTED : speechPresent ? CREST_SPEECH : CREST_QUIET
    const acousticConfirmation = this.fastEnvelope > ABSOLUTE_FLOOR
      && crest > crestLimit
      && this.fastEnvelope > reference * ratio
      && slope > reference * slopeRatio
      && speechSpectralContrast
      && broadbandSpeechTransient

    // A trusted pointerdown or keydown is not a hint that a click may have
    // happened - it is proof that one did. The acoustic test only decides whether
    // it was loud enough to clear the bar, and a quiet mouse sits at 4.5-7 kHz,
    // inside the sibilant zone, where it does not: that is precisely the click the
    // model leaves in and the listener hears in a quiet room. So while no voice is
    // present, the event alone is enough, because there is nothing to damage.
    // Measured on a real mouse recording through the production chain: peak in
    // transient blocks -46.7 -> -67.5 dBFS, with the level between clicks unchanged.
    //
    // Over speech the acoustic veto stays. There the repair takes the high band
    // down to half a per cent, and spending that on a click nobody could have
    // heard would cost more than it saves.
    //
    // Where the repair lands is a separate question from whether to make one. The
    // event announces a click the capture buffer has not delivered yet, so the
    // repair waits out the learned lag before firing; until anything has been
    // learned that wait is zero and this reads exactly as it did before.
    //
    // "No voice" is not the same as "nothing to damage", which cost a recording of
    // loud dense typing dearly before the background was tested too. There the
    // model on its own leaves one block within 44 dB of the peak, and the repair
    // firing on every keystroke turned that into fifteen: it is the quiet click the
    // model misses, and a loud one it already handles. Requiring the background of
    // the last 48 ms to sit at or under the silence floor takes that recording back
    // to ten and changes nothing at all on the three where the repair earns its
    // place. A ramp on the gate's own edge was tried first, on the theory that a
    // 22 dB cut in one sample is itself a click, and made every recording slightly
    // worse.
    const keyboard = this.keyboardArm > 0
    const pointer = !keyboard && this.pointerArm > 0
    const hintedAt = keyboard ? this.keyboardHintAt : this.pointerHintAt
    const trustedSpent = keyboard ? this.keyboardTrusted : this.pointerTrusted
    const trustedInSilence = hinted
      && !speechPresent
      && this.medianValue <= ABSOLUTE_FLOOR
      && !trustedSpent
      && hintedAt >= 0
      && at - hintedAt >= this.lagSamples
    // A stretch that has run out of budget is stepped over whole - it does not
    // consume the refractory period and it does not take the arm down. Marking the
    // click as seen and passed over was tried instead and is worse by a factor of
    // two on the recording with the most audible residue: an event whose arm has
    // been spent cannot be repaired when the budget comes back a moment later.
    this.repairRate -= this.repairRate * this.repairRateDecay
    const worthRepairing = this.repairRate < REPAIR_RATE_LIMIT
    const repairCandidate =
      at >= this.warmupSamples
      && this.refractory === 0
      && worthRepairing
      && (acousticConfirmation || trustedInSilence)

    if (repairCandidate && this.mode === 'quiet-only' && speechConfirmed) {
      // This mode is deliberately conservative: an event which the acoustic
      // detector confirms under established speech is counted and consumed, but
      // never reaches the interpolation branch. Consuming its arm matters; if it
      // survived until the next pause, the trusted-event path could repair an
      // unrelated piece of otherwise clean audio.
      this.skippedDuringSpeech++
      this.refractory = this.refractorySamples
      if (keyboard) {
        this.keyboardArm = 0
        this.keyboardHintAt = -1
      }
      if (pointer) {
        this.pointerArm = 0
        this.pointerHintAt = -1
      }
    } else if (repairCandidate) {
      this.addRepairEvent(at, speechConfirmed, keyboard, pointer)
      if (acousticConfirmation) {
        // The microphone settled this one by itself, which also settles where the
        // event sat relative to the sound - the only way that offset is ever
        // observable. Then the arm has done its work and comes down.
        //
        // Only in silence, though. Driven in a browser against continuous speech,
        // the estimate latched onto 11-13 ms and stayed there, which is not the
        // capture path: it is the wait for the next voiced transient, and with a
        // hint relaxing the thresholds one of those arrives within a pitch period
        // of any event whatsoever. In a pause there is nothing else for the
        // detector to fire on, so what it finds is the click.
        if (hinted && !speechPresent && hintedAt >= 0) this.recordLag(at - hintedAt)
        if (keyboard) {
          this.keyboardArm = 0
          this.keyboardHintAt = -1
        }
        if (pointer) {
          this.pointerArm = 0
          this.pointerHintAt = -1
        }
      } else {
        // A trusted repair is a guess about where the click is, and taking the arm
        // down with it would destroy the only evidence that could correct the
        // guess: the arm has to outlive it, or the lag can never be learned at
        // all. Firing once per event is enough, so that is tracked separately.
        if (keyboard) this.keyboardTrusted = true
        else if (pointer) this.pointerTrusted = true
      }
    }

    const referenceCoef = this.fastEnvelope > this.referencePeak
      ? this.referenceAttackCoef
      : this.referenceReleaseCoef
    this.referencePeak += (this.fastEnvelope - this.referencePeak) * referenceCoef
    // An arm that runs out takes its timestamp with it, so a later confirmation
    // cannot be measured against an event that is no longer standing.
    if (this.pointerArm > 0 && --this.pointerArm === 0) this.pointerHintAt = -1
    if (this.keyboardArm > 0 && --this.keyboardArm === 0) this.keyboardHintAt = -1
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
      && this.speechEnvelope >= Math.max(this.speechLevel, this.fastEnvelope * 1.15)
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
    const repaired = mix(interpolatedLow, low, event.lowKeep)
      + mix(interpolatedHigh, high, event.highKeep)
    const limit = Math.abs(raw)
    return repaired > limit ? limit : repaired < -limit ? -limit : repaired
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
