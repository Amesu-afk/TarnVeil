// Подавитель щелчков: стук клавиш, клик мыши, ноготь по столу.
//
// Зачем отдельно от шумодава: он работает поверх ЛЮБОГО режима, включая выключенный и
// браузерный, где щелчки не давит вообще никто. Нейросетевые режимы щелчки берут, но не
// целиком — маска считается по кадру в десятки миллисекунд, а щелчок короче,
// и часть фронта успевает пройти. Здесь же ровно один класс звуков, и на него хватает
// обычной обработки сигналов с реакцией в доли миллисекунды.
//
// Главная опасность такого подавителя — спутать щелчок со взрывным согласным («п», «т»)
// или с шипящим («с», «ш») и сожрать согласные. Поэтому две страховки:
//
//  1. Приглушается ТОЛЬКО верхняя полоса, выше 2 кГц. Основной тон и первая форманта —
//     то, на чём держится голос, — остаются ниже раздела и не трогаются вовсе, и
//     ошибка детектора звучит как «согласный на 10 мс глуше», а не как дырка в слове.
//  2. Признак щелчка — не громкость и не «много верха» (у «с» верха сколько угодно), а
//     СКОРОСТЬ нарастания: быстрая огибающая против медленной ПИКОВОЙ. Щелчок выходит на
//     максимум за миллисекунду и обгоняет недавние пики речи, шипящий разгоняется десятки
//     миллисекунд, и опора успевает за ним. Почему именно пиковая, а не среднее по
//     времени — см. PEAK_RISE_RATIO ниже: на среднем детектор ловил сам голос.
//
// Плюс упреждение на 1,3 мс: сигнал задерживается, а детектор смотрит вперёд, поэтому
// приглушение успевает начаться ДО того, как фронт щелчка дойдёт до выхода.

// Раздел полос: ТРИ однополюсных фильтра подряд с частотой 3 кГц каждый, то есть
// 18 дБ/окт с реальным изломом около 1,5 кГц. Ниже излома — тело голоса, его не трогаем.
//
// Первая версия делила одним полюсом, и замер объяснил жалобу «щелчки всё равно
// пробиваются»: пологий срез оставлял в НИЖНЕЙ полосе треть щелчка (для 6 кГц —
// −10 дБ), а нижнюю полосу мы не приглушаем. Сколько ни углубляй приглушение верха,
// сильнее −10 дБ щелчок было не задавить. Крутой срез убирает эту утечку: на 6 кГц
// в нижнюю полосу просачивается уже −21 дБ, ровно вровень с глубиной приглушения.
const CROSSOVER_HZ = 3000
const CROSSOVER_POLES = 3
// Быстрая огибающая: за ней следит детектор.
const FAST_MS = 0.5

// С ЧЕМ сравнивается быстрая огибающая — самое важное место подавителя.
//
// Сначала здесь стояло среднее по времени (30 мс), и это было ошибкой, которую нашла
// живая проверка: «счётчик растёт, даже когда я говорю и не щёлкаю, и очень быстро».
// Замер по настоящей речи подтвердил — 57 срабатываний за 9,8 секунды без единого щелчка,
// причём приглушение висело на голосе 30% времени. Причина в природе речи: она состоит из
// гортанных импульсов (каждые 5–10 мс), и её ПИКИ вдвое-втрое выше СРЕДНЕГО. Детектор,
// сравнивающий пик со средним, ловил не щелчки, а сам голос.
//
// Поэтому опора — медленная пиковая огибающая: щелчок обязан превысить недавние пики
// речи, а не её среднее. Гортанные импульсы своего же пика не превышают, а удар по
// клавише — превышает, потому и слышен человеку как чужеродный.
const PEAK_ATTACK_MS = 20
const PEAK_RELEASE_MS = 250
const PEAK_RISE_RATIO = 2.5

// Ниже этого уровня верхней полосы ничего не ищем: в тишине гоняться не за чем.
// Клик мыши заметно тише удара по клавише, поэтому порог низкий.
const ABSOLUTE_FLOOR = 0.002
// Насколько приглушается верхняя полоса на щелчке (−21 дБ). В ноль нельзя: у щелчка и
// речи общий спектр, и полный вырез слышен как проглоченный согласный.
const DUCK_GAIN = 0.09
// Неглубокий провал по ВСЕЙ полосе на время щелчка (−8 дБ). Он забирает то, что верхняя
// полоса забрать не может, — низкое «ток» от удара по дну клавиши.
//
// И он же — единственная часть подавителя, способная съесть слово: тело голоса живёт
// в нижней полосе, и только этот провал по ней бьёт. Из живой проверки: «щёлкаешь мышкой
// — режет звук, проглатываются слова». Поэтому провал разрешён ТОЛЬКО когда человек
// в этот момент молчит (см. SPEECH_PRESENT_LEVEL). Щелчок в паузе давится целиком,
// щелчок под речью — только верхом. Тихий стук лучше проглоченного слова.
const BODY_DUCK_GAIN = 0.4
// Уровень нижней полосы, выше которого считаем, что человек говорит прямо сейчас.
// Порог низкий намеренно: ошибиться в сторону «говорит» безопасно, в обратную — нет.
const SPEECH_PRESENT_LEVEL = 0.01
const SPEECH_ENV_MS = 20
// Удержание после срабатывания. Настоящая клавиша — это не один щелчок: сначала щелчок
// механизма, потом стук донышка и звон корпуса, всё вместе десятки миллисекунд. Детектор
// ловит фронт, а без удержания приглушение начинало отпускать сразу и выпускало хвост
// удара наружу — ровно то, что слышно как «клава пробивается». 12 мс: при 20 мс плюс
// отпускание приглушение висело на речи заметно дольше самого удара.
const HOLD_MS = 12
// Приглушение вводится за доли миллисекунды, снимается за ~5 мс — чтобы не щёлкать самим
// приглушением, но и не тянуть провал по речи дольше необходимого.
const GAIN_DOWN = 0.15
const GAIN_UP = 0.004
// Упреждение: столько сигнал ждёт, пока детектор смотрит вперёд.
const LOOKAHEAD_MS = 1.33
// DOM-событие мыши и соответствующий звук приходят в AudioWorklet разными путями.
// Аудиозахват обычно отстаёт на несколько десятков миллисекунд, поэтому в Smart не
// глушим голос сразу по событию, а на короткое время повышаем чувствительность и ждём
// акустическое подтверждение. Так и задержка покрыта, и бесшумная мышь не делает дырку.
const SMART_POINTER_ARM_MS = 60

export type ClickSuppressionStrength = 'balanced' | 'smart' | 'smartnet-v2' | 'strong'
export type InputNoiseKind = 'pointer' | 'keyboard'

const CLICK_PROFILES = {
  balanced: {
    peakRiseRatio: PEAK_RISE_RATIO,
    speechPeakRiseRatio: PEAK_RISE_RATIO,
    instantPeakRatio: 0,
    absoluteFloor: ABSOLUTE_FLOOR,
    speechPresentLevel: SPEECH_PRESENT_LEVEL,
    duckGain: DUCK_GAIN,
    silentBodyGain: BODY_DUCK_GAIN,
    speechBodyGain: 1,
    holdMs: HOLD_MS,
    pointerDuckGain: DUCK_GAIN,
    pointerSilentBodyGain: BODY_DUCK_GAIN,
    pointerSpeechBodyGain: 1,
    pointerHoldMs: HOLD_MS,
    // У подтверждённой клавиши можно безопасно приглушить и низ: это не догадка
    // акустического детектора, поэтому голос сам по себе такой режим не включит.
    keyboardDuckGain: 0.05,
    keyboardBodyGain: 0.52,
    keyboardHoldMs: 18,
    lookaheadMs: LOOKAHEAD_MS,
  },
  // ПРОФИЛЬ ПРЕЖНЕГО КАСКАДА GTCRN, в проде НЕДОСТИЖИМ: clickSuppressionProfile()
  // возвращает только balanced/smartnet-v2/strong, живым этот профиль держат лишь
  // собственные тесты. Числа ниже мерены на сигнале ПОСЛЕ GTCRN — тот убирал
  // стационарный фон до этого фильтра, и на очищенном сигнале детектор можно было
  // делать чувствительнее, приглушая не только верх, но и низкое «ток» клавиши.
  // К SmartNet они не применимы: у него свой профиль smartnet-v2. Оставлен только
  // ради собственных тестов профиля — каскад GTCRN, под который он снимался, удалён.
  //
  // Отличие от strong осталось прежним: strong стоит ДО DeepFilterNet и видит сырую
  // импульсную речь, поэтому у него гораздо более высокий speechPeakRiseRatio.
  smart: {
    peakRiseRatio: 2.1,
    // После GTCRN громкая речь заметно поднимает опорную огибающую, и порог 2.7×
    // переставал видеть тихую мышь. 2.15× всё ещё выше обычных пиков обработанной речи,
    // но не требует, чтобы клик был громче говорящего почти втрое.
    speechPeakRiseRatio: 2.15,
    // Дополнительный признак для тихой мыши поверх громкой речи: одиночный сырой пик
    // может быть заметно выше огибающей, даже если усреднённая атака уже не обгоняет её.
    instantPeakRatio: 2.15,
    absoluteFloor: 0.0015,
    speechPresentLevel: 0.006,
    duckGain: 0.025,
    silentBodyGain: 0.20,
    // Живая проверка показала, что −2,9 дБ (0.72) оставляют мышь отчётливо слышимой
    // под голосом. Детектор работает уже после GTCRN и прошёл защиту от импульсной
    // речи, поэтому короткий провал можно углубить, не растягивая его на слово.
    speechBodyGain: 0.35,
    // В эти числа входит 6 мс look-ahead: фактически на выходе остаётся около 12–14 мс.
    holdMs: 20,
    // Pointer-событие подтверждает именно механический клик, а не согласный. Для него
    // разрешён более глубокий, но ещё более короткий провал всей полосы.
    pointerDuckGain: 0.012,
    pointerSilentBodyGain: 0.16,
    pointerSpeechBodyGain: 0.22,
    pointerHoldMs: 20,
    keyboardDuckGain: 0.02,
    keyboardBodyGain: 0.28,
    keyboardHoldMs: 24,
    // Событие клавиши приходит из UI-потока позже акустического фронта. GTCRN уже
    // добавляет больше этой задержки, поэтому 6 мс здесь не меняют класс тракта.
    lookaheadMs: 6,
  },
  // «Сильное» выбирают осознанно ради максимальной чистоты. Здесь разрешён короткий
  // провал тела сигнала и под речью: −3 дБ на 18 мс заметно тише для низкого «тока»
  // клавиши, но ещё не превращает слово в дырку.
  strong: {
    peakRiseRatio: 2.1,
    // На сыром сигнале сама речь импульсна: гортанные атаки и «п/т» легко дают 2×.
    // Под уже обнаруженной речью требуем значительно более чужеродный фронт; в паузе
    // сохраняем высокую чувствительность к тихой мыши.
    speechPeakRiseRatio: 5.0,
    instantPeakRatio: 0,
    absoluteFloor: 0.0015,
    speechPresentLevel: 0.006,
    duckGain: 0.04,
    silentBodyGain: 0.28,
    speechBodyGain: 0.70,
    holdMs: 18,
    pointerDuckGain: 0.04,
    pointerSilentBodyGain: 0.28,
    pointerSpeechBodyGain: 0.70,
    pointerHoldMs: 18,
    keyboardDuckGain: 0.02,
    keyboardBodyGain: 0.40,
    keyboardHoldMs: 22,
    // Даём событию pointer/key несколько миллисекунд дойти из UI-потока до worklet.
    // У DeepFilterNet всё равно около 40 мс задержки, поэтому эта прибавка приемлема.
    lookaheadMs: 6,
  },
} as const

// Коэффициент однополюсного фильтра по постоянной времени.
function onePole(ms: number, sampleRate: number): number {
  return 1 - Math.exp(-1 / ((ms / 1000) * sampleRate))
}

export class ClickSuppressor {
  private readonly crossover: number
  private readonly fastCoef: number
  private readonly peakAttackCoef: number
  private readonly peakReleaseCoef: number
  private readonly speechCoef: number
  private readonly delay: Float32Array
  private readonly holdSamples: number
  private readonly pointerHoldSamples: number
  private readonly pointerArmSamples: number
  private readonly keyboardHoldSamples: number
  private readonly profile: (typeof CLICK_PROFILES)[keyof typeof CLICK_PROFILES]
  private readonly confirmSmartPointer: boolean
  private delayIndex = 0
  private hold = 0
  private pointerHold = 0
  private pointerArm = 0
  private keyboardHold = 0
  // Сколько раз детектор срабатывал. Нужен как обратная связь: без него нельзя отличить
  // «детектор слеп» от «сработал, но приглушения не хватило», а на слух это одно и то же —
  // «щелчки всё равно слышно». Считаем НАЧАЛА срабатываний, а не отсчёты под приглушением.
  detections = 0
  private ducking = false

  // Отдельные состояния для детектора (по «свежему» сигналу) и для выхода (по
  // задержанному): один и тот же фильтр на два разных потока не натянуть. По полюсу
  // на каскад в каждом.
  private readonly detectLow = new Float64Array(CROSSOVER_POLES)
  private readonly outputLow = new Float64Array(CROSSOVER_POLES)
  private fastEnv = 0
  private peakEnv = 0
  private lowEnv = 0
  private gain = 1
  private bodyGain = 1

  constructor(sampleRate: number, strength: ClickSuppressionStrength = 'balanced') {
    if (strength === 'smartnet-v2') {
      throw new Error('smartnet-v2 must use ClickSuppressorV2')
    }
    this.profile = CLICK_PROFILES[strength]
    this.confirmSmartPointer = strength === 'smart'
    this.crossover = 1 - Math.exp((-2 * Math.PI * CROSSOVER_HZ) / sampleRate)
    this.fastCoef = onePole(FAST_MS, sampleRate)
    this.peakAttackCoef = onePole(PEAK_ATTACK_MS, sampleRate)
    this.peakReleaseCoef = onePole(PEAK_RELEASE_MS, sampleRate)
    this.speechCoef = onePole(SPEECH_ENV_MS, sampleRate)
    this.delay = new Float32Array(Math.max(1, Math.round((this.profile.lookaheadMs / 1000) * sampleRate)))
    this.holdSamples = Math.round((this.profile.holdMs / 1000) * sampleRate)
    this.pointerHoldSamples = Math.round((this.profile.pointerHoldMs / 1000) * sampleRate)
    this.pointerArmSamples = Math.round((SMART_POINTER_ARM_MS / 1000) * sampleRate)
    this.keyboardHoldSamples = Math.round((this.profile.keyboardHoldMs / 1000) * sampleRate)
  }

  // Сбрасывает состояние: узел переиспользуется между захватами микрофона, и хвост
  // прошлого разговора в фильтрах ни к чему.
  reset(): void {
    this.delay.fill(0)
    this.delayIndex = 0
    this.detectLow.fill(0)
    this.outputLow.fill(0)
    this.fastEnv = 0
    this.peakEnv = 0
    this.lowEnv = 0
    this.gain = 1
    this.bodyGain = 1
    this.hold = 0
    this.pointerHold = 0
    this.pointerArm = 0
    this.keyboardHold = 0
    this.ducking = false
    this.detections = 0
  }

  // Подсказка от реального pointer/key события в окне приложения. Содержимого ввода
  // здесь нет — только точный момент механического удара. Lookahead успевает задержать
  // акустический сигнал до прихода этой подсказки.
  hintInputNoise(kind: InputNoiseKind = 'pointer'): void {
    if (kind === 'keyboard') {
      this.keyboardHold = Math.max(this.keyboardHold, this.keyboardHoldSamples)
    } else if (this.confirmSmartPointer) {
      this.pointerArm = Math.max(this.pointerArm, this.pointerArmSamples)
    } else {
      this.pointerHold = Math.max(this.pointerHold, this.pointerHoldSamples)
    }
  }

  // Каскад однополюсных фильтров. Состояние последнего каскада и есть нижняя полоса.
  private lowpass(state: Float64Array, sample: number): number {
    let value = sample
    for (let pole = 0; pole < state.length; pole++) {
      state[pole] += (value - state[pole]) * this.crossover
      value = state[pole]
    }
    return value
  }

  process(input: Float32Array, output: Float32Array): void {
    for (let i = 0; i < input.length; i++) {
      const sample = input[i]

      // Детектор: низ и верх «свежего» сигнала. Верх даёт признак щелчка, низ —
      // признак «человек сейчас говорит».
      const detectLow = this.lowpass(this.detectLow, sample)
      const detectHigh = Math.abs(sample - detectLow)
      this.fastEnv += (detectHigh - this.fastEnv) * this.fastCoef
      this.lowEnv += (Math.abs(detectLow) - this.lowEnv) * this.speechCoef

      const speechPresent = this.lowEnv >= this.profile.speechPresentLevel
      const peakRiseRatio = speechPresent
        ? this.profile.speechPeakRiseRatio
        : this.profile.peakRiseRatio
      const envelopeClick = this.fastEnv > this.profile.absoluteFloor
        && this.fastEnv > this.peakEnv * peakRiseRatio
      const instantClick = speechPresent
        && this.profile.instantPeakRatio > 0
        && detectHigh > this.profile.absoluteFloor * 1.5
        && detectHigh > this.peakEnv * this.profile.instantPeakRatio
      const clicking = envelopeClick || instantClick
      if (clicking) this.hold = this.holdSamples
      else if (this.hold > 0) this.hold--
      if (this.pointerArm > 0) {
        const confirmedPointer = this.fastEnv > this.profile.absoluteFloor * 0.55
          && this.fastEnv > this.peakEnv * 1.15
        if (confirmedPointer) {
          this.pointerHold = this.pointerHoldSamples
          this.pointerArm = 0
        } else {
          this.pointerArm--
        }
      }
      const pointerHinted = this.pointerHold > 0
      const keyboardHinted = this.keyboardHold > 0
      const ducking = clicking || this.hold > 0 || pointerHinted || keyboardHinted
      if (ducking && !this.ducking) this.detections++
      this.ducking = ducking

      // Опору ведём ВСЕГДА, и в этом весь смысл медленной атаки: за 2 мс щелчка она
      // почти не сдвинется, а за 30 мс шипящего успеет подняться и снимет приглушение.
      // Пробовали замораживать её на время срабатывания — получили залипание: «с» и «ш»
      // держали детектор включённым всю свою длину и глохли целиком.
      const rising = this.fastEnv > this.peakEnv
      this.peakEnv += (this.fastEnv - this.peakEnv) * (rising ? this.peakAttackCoef : this.peakReleaseCoef)

      const target = keyboardHinted
        ? this.profile.keyboardDuckGain
        : pointerHinted
          ? this.profile.pointerDuckGain
        : ducking
          ? this.profile.duckGain
          : 1
      this.gain += (target - this.gain) * (target < this.gain ? GAIN_DOWN : GAIN_UP)
      const bodyTarget = keyboardHinted
        ? this.profile.keyboardBodyGain
        : pointerHinted
          ? speechPresent
            ? this.profile.pointerSpeechBodyGain
            : this.profile.pointerSilentBodyGain
        : ducking
          ? !speechPresent
            ? this.profile.silentBodyGain
            : this.profile.speechBodyGain
          : 1
      this.bodyGain += (bodyTarget - this.bodyGain) * (bodyTarget < this.bodyGain ? GAIN_DOWN : GAIN_UP)

      // Выход: тот же сигнал, но задержанный, — приглушение приходит на фронт щелчка,
      // а не вдогонку.
      const delayed = this.delay[this.delayIndex]
      this.delay[this.delayIndex] = sample
      this.delayIndex = (this.delayIndex + 1) % this.delay.length

      const low = this.lowpass(this.outputLow, delayed)
      output[i] = (low + (delayed - low) * this.gain) * this.bodyGain
      if (this.pointerHold > 0) this.pointerHold--
      if (this.keyboardHold > 0) this.keyboardHold--
    }
  }
}

export const CLICK_SUPPRESSOR_NODE = 'tarnveil-click-suppressor'

export function clickSuppressorLookaheadMs(strength: ClickSuppressionStrength): number {
  if (strength === 'smartnet-v2') return 8
  return CLICK_PROFILES[strength].lookaheadMs
}
