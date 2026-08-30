// Обвязка сигнальной обработки для GTCRN: передискретизация 48↔16 кГц, БПФ,
// перекрывающиеся окна и отдельный путь верхней полосы. Сама нейросеть считается в
// Worker (см. gtcrnWorker.ts), а здесь то, что можно проверить тестами без ONNX и без
// Web Audio.
//
// Модель обучена на 16 кГц и принимает по одному кадру STFT: окно 512, шаг 256, окно —
// КОРЕНЬ из ханновского. Корень берётся дважды — на анализе и на синтезе, — и в сумме
// на 50-процентном перекрытии даёт ровно единицу, поэтому склейка не даёт ни провалов,
// ни гребёнки.

export const MODEL_RATE = 16000
export const DEVICE_RATE = 48000
// Отношение частот целое, и это сильно упрощает жизнь: никакой дробной интерполяции,
// только прореживание и вставка нулей через фильтр.
export const RATE_RATIO = DEVICE_RATE / MODEL_RATE // 3
export const FRAME = 512
export const HOP = 256
export const BINS = FRAME / 2 + 1 // 257
// Блок обмена с воркером: 768 отсчётов на 48 кГц — это ровно 256 на 16 кГц, то есть
// ровно один шаг STFT. Любой другой размер тянул бы за собой дробный остаток.
export const BLOCK_48K = HOP * RATE_RATIO // 768

// Периодическое окно Ханна в степени 0.5.
export function sqrtHannWindow(size: number): Float32Array {
  const window = new Float32Array(size)
  for (let i = 0; i < size; i++) {
    window[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
  }
  return window
}

// Комплексное БПФ по основанию 2, на месте. Своё, потому что ради одного размера 512
// тянуть зависимость незачем, а в Worker всё равно нужен код без DOM.
export class Fft {
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly reverse: Uint32Array

  constructor(private readonly size: number) {
    if ((size & (size - 1)) !== 0) throw new Error('Размер БПФ должен быть степенью двойки')
    this.cos = new Float32Array(size / 2)
    this.sin = new Float32Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / size)
      this.sin[i] = Math.sin((-2 * Math.PI * i) / size)
    }
    // Таблица перестановки бит: считаем один раз, дальше только читаем.
    const bits = Math.log2(size)
    this.reverse = new Uint32Array(size)
    for (let i = 0; i < size; i++) {
      let value = 0
      for (let bit = 0; bit < bits; bit++) if (i & (1 << bit)) value |= 1 << (bits - 1 - bit)
      this.reverse[i] = value
    }
  }

  // inverse=true считает обратное преобразование БЕЗ деления на N — делит вызывающий.
  transform(re: Float32Array, im: Float32Array, inverse = false): void {
    const n = this.size
    for (let i = 0; i < n; i++) {
      const j = this.reverse[i]
      if (j > i) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp
        tmp = im[i]; im[i] = im[j]; im[j] = tmp
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const twiddle = k * step
          const wr = this.cos[twiddle]
          const wi = inverse ? -this.sin[twiddle] : this.sin[twiddle]
          const a = i + k
          const b = a + len / 2
          const tr = re[b] * wr - im[b] * wi
          const ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
    }
  }
}

// Полосовой фильтр для передискретизации: окно-синк со срезом чуть ниже 8 кГц (половины
// частоты модели). Тот же набор коэффициентов работает и на прореживании, и на вставке
// нулей — меняется только усиление.
function designLowpass(taps: number, cutoffRatio: number): Float32Array {
  const filter = new Float32Array(taps)
  const middle = (taps - 1) / 2
  let sum = 0
  for (let i = 0; i < taps; i++) {
    const x = i - middle
    const sinc = x === 0 ? 2 * cutoffRatio : Math.sin(2 * Math.PI * cutoffRatio * x) / (Math.PI * x)
    // Окно Хэмминга: боковые лепестки ниже −40 дБ, чего для антиалиасинга достаточно.
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1))
    filter[i] = sinc * window
    sum += filter[i]
  }
  for (let i = 0; i < taps; i++) filter[i] /= sum
  return filter
}

// 48 отсчётов на 48 кГц — это 1 мс задержки фильтра, приемлемо на фоне 32 мс окна модели.
const RESAMPLE_TAPS = 49
// Срез 7,2 кГц: с запасом ниже 8 кГц, чтобы к границе фильтр уже успел закрыться и
// зеркальные частоты не заворачивались в полосу.
const RESAMPLE_CUTOFF = 7200 / DEVICE_RATE

// Прореживание 48 → 16 кГц: фильтруем на 48 и берём каждый третий отсчёт.
export class Downsampler {
  private readonly filter = designLowpass(RESAMPLE_TAPS, RESAMPLE_CUTOFF)
  private readonly history = new Float32Array(RESAMPLE_TAPS)

  reset(): void {
    this.history.fill(0)
  }

  // input.length обязан делиться на RATE_RATIO; output.length = input.length / 3.
  process(input: Float32Array, output: Float32Array): void {
    const taps = this.filter.length
    for (let i = 0; i < input.length; i++) {
      // Сдвиговый регистр: короткий, копирование дешевле кольца с двумя индексами.
      this.history.copyWithin(1, 0, taps - 1)
      this.history[0] = input[i]
      if (i % RATE_RATIO !== RATE_RATIO - 1) continue
      let sum = 0
      for (let k = 0; k < taps; k++) sum += this.history[k] * this.filter[k]
      output[(i / RATE_RATIO) | 0] = sum
    }
  }
}

// Интерполяция 16 → 48 кГц: между отсчётами вставляем нули и фильтруем. Усиление ×3
// компенсирует потерю энергии на нулях.
export class Upsampler {
  private readonly filter = designLowpass(RESAMPLE_TAPS, RESAMPLE_CUTOFF)
  private readonly history = new Float32Array(RESAMPLE_TAPS)

  reset(): void {
    this.history.fill(0)
  }

  // output.length = input.length * 3.
  process(input: Float32Array, output: Float32Array): void {
    const taps = this.filter.length
    let out = 0
    for (let i = 0; i < input.length; i++) {
      for (let phase = 0; phase < RATE_RATIO; phase++) {
        this.history.copyWithin(1, 0, taps - 1)
        this.history[0] = phase === 0 ? input[i] * RATE_RATIO : 0
        let sum = 0
        for (let k = 0; k < taps; k++) sum += this.history[k] * this.filter[k]
        output[out++] = sum
      }
    }
  }
}

// Накопитель кадров STFT и склейка обратно. Отдаёт кадр на каждые HOP новых отсчётов,
// принимает обработанный спектр и возвращает столько же отсчётов сигнала.
export class StftFramer {
  private readonly window = sqrtHannWindow(FRAME)
  private readonly fft = new Fft(FRAME)
  private readonly input = new Float32Array(FRAME)
  private readonly overlap = new Float32Array(FRAME)
  private readonly re = new Float32Array(FRAME)
  private readonly im = new Float32Array(FRAME)

  reset(): void {
    this.input.fill(0)
    this.overlap.fill(0)
  }

  // Принимает HOP новых отсчётов, кладёт спектр кадра в spectrum как пары [re, im]
  // длиной BINS * 2 — ровно тот формат, которого ждёт вход `mix` модели.
  analyze(samples: Float32Array, spectrum: Float32Array): void {
    this.input.copyWithin(0, HOP)
    this.input.set(samples, FRAME - HOP)
    for (let i = 0; i < FRAME; i++) {
      this.re[i] = this.input[i] * this.window[i]
      this.im[i] = 0
    }
    this.fft.transform(this.re, this.im)
    for (let bin = 0; bin < BINS; bin++) {
      spectrum[bin * 2] = this.re[bin]
      spectrum[bin * 2 + 1] = this.im[bin]
    }
  }

  // Обратное преобразование с перекрытием-сложением. Возвращает HOP готовых отсчётов.
  synthesize(spectrum: Float32Array, output: Float32Array): void {
    for (let bin = 0; bin < BINS; bin++) {
      this.re[bin] = spectrum[bin * 2]
      this.im[bin] = spectrum[bin * 2 + 1]
      // Верхняя половина спектра — зеркальное сопряжение нижней: сигнал вещественный.
      if (bin > 0 && bin < BINS - 1) {
        this.re[FRAME - bin] = spectrum[bin * 2]
        this.im[FRAME - bin] = -spectrum[bin * 2 + 1]
      }
    }
    this.fft.transform(this.re, this.im, true)
    for (let i = 0; i < FRAME; i++) {
      this.overlap[i] += (this.re[i] / FRAME) * this.window[i]
    }
    output.set(this.overlap.subarray(0, HOP))
    this.overlap.copyWithin(0, HOP)
    this.overlap.fill(0, FRAME - HOP)
  }
}

// Задержка низкого пути в отсчётах при 48 кГц: 46 вносит пара фильтров передискретизации
// (прореживание берёт последний отсчёт тройки, отсюда не 48, а 46), 768 — кадр STFT.
// Число замерено импульсом и закреплено тестом: на нём держится совмещение полос, а
// ошибка даже в пару отсчётов слышна на стыке как провал в верхах.
export const LOW_PATH_DELAY = 46 + HOP * RATE_RATIO // 814

// Свёртка двух фильтров. Сигнал проходит фильтр передискретизации дважды — на
// прореживании и на интерполяции, — поэтому АЧХ низкого пути равна КВАДРАТУ одиночной.
// Вычитать из исходника надо именно её, иначе на стыке полос останется горб или яма.
function convolve(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length - 1)
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) out[i + j] += a[i] * b[j]
  }
  return out
}

// По какому куску спектра судим о верхней полосе: 4–8 кГц — самый верх того, что модель
// вообще слышит, и ближайшее к 8–24 кГц по характеру звука. Ниже брать нельзя: там тело
// голоса, оно почти не давится, и верх остался бы шипеть на каждой фразе.
export const HIGH_REF_FROM_BIN = Math.round((4000 * FRAME) / MODEL_RATE)

// Во сколько раз модель приглушила свой верхний край. Это и есть команда для полосы,
// которой модель не видит: решить сама, шум там или шипящая согласная, она не может.
// На входе — спектры кадра до и после модели, парами [re, im], как их принимает и
// отдаёт граф.
export function highBandGain(mix: Float32Array, enhanced: Float32Array): number {
  let mixEnergy = 0
  let enhancedEnergy = 0
  for (let bin = HIGH_REF_FROM_BIN; bin < BINS; bin++) {
    mixEnergy += mix[bin * 2] ** 2 + mix[bin * 2 + 1] ** 2
    enhancedEnergy += enhanced[bin * 2] ** 2 + enhanced[bin * 2 + 1] ** 2
  }
  // На входе тишина — поднимать верх не из чего, и делить тоже не на что.
  if (mixEnergy < 1e-12) return 0
  return Math.min(1, Math.sqrt(enhancedEnergy / mixEnergy))
}

// GTCRN и near-field refiner хорошо убирают основной шум, но небольшой стационарный
// остаток остаётся слышен между гармониками голоса. Этот постфильтр запоминает остаток
// только на кадрах, где рядом нет говорящего или сама модель уже сильно закрыла вход,
// и затем вычитает его по каждой частотной ячейке. Поэтому белый шум не открывается
// целиком вместе с голосом, а сильные речевые гармоники быстро проходят поверх пола.
// Тело речи до 4 кГц намеренно не трогаем: живая проверка показала, что тихий голос
// near-field классификатор иногда принимает за дальний, и полный спектральный гейт
// делал его ещё тише. Основной GTCRN эту полосу уже обработал.
const RESIDUAL_NOISE_FROM_BIN = Math.round((4000 * FRAME) / MODEL_RATE)

export class ResidualNoisePostFilter {
  private readonly noisePower = new Float64Array(BINS)
  private readonly gains = new Float32Array(BINS).fill(1)
  private learnFrames = 0

  reset(): void {
    this.noisePower.fill(0)
    this.gains.fill(1)
    this.learnFrames = 0
  }

  process(
    mixture: Float32Array,
    enhanced: Float32Array,
    nearProbability: number,
  ): void {
    let mixtureEnergy = 0
    let enhancedEnergy = 0
    for (let bin = 2; bin < BINS; bin++) {
      mixtureEnergy += mixture[bin * 2] ** 2 + mixture[bin * 2 + 1] ** 2
      enhancedEnergy += enhanced[bin * 2] ** 2 + enhanced[bin * 2 + 1] ** 2
    }
    const modelGain = mixtureEnergy > 1e-12
      ? Math.sqrt(enhancedEnergy / mixtureEnergy)
      : 0
    const canLearnNoise = nearProbability < 0.58 || modelGain < 0.45
    this.learnFrames = canLearnNoise ? this.learnFrames + 1 : 0
    // Не принимаем одиночную атаку слова или щелчок за стационарный шум. Четыре кадра
    // — 64 мс: белый шум переживёт их, согласный или мышь — нет.
    const learnNoise = this.learnFrames >= 4

    for (let bin = RESIDUAL_NOISE_FROM_BIN; bin < BINS; bin++) {
      const reIndex = bin * 2
      const imIndex = reIndex + 1
      const power = enhanced[reIndex] ** 2 + enhanced[imIndex] ** 2
      let floor = this.noisePower[bin]
      if (learnNoise) {
        if (floor <= 1e-14) floor = power
        else {
          // Вниз адаптируемся быстрее, чтобы исчезнувший шум не продолжал резать речь;
          // вверх — медленно, иначе протяжная гласная сама станет «полом шума».
          floor += (power - floor) * (power < floor ? 0.12 : 0.012)
        }
        this.noisePower[bin] = floor
      } else if (floor > 0 && power < floor * 0.35) {
        floor += (power - floor) * 0.04
        this.noisePower[bin] = floor
      }

      let target = 1
      if (floor > 1e-14) {
        // При уровне около запомненного пола оставляем 12% амплитуды (−18,4 дБ).
        // При восьмикратной мощности над полом ячейка полностью открывается.
        const amount = Math.max(0, Math.min(1, (power / floor - 1.15) / 6.85))
        const smooth = amount * amount * (3 - 2 * amount)
        target = 0.12 + 0.88 * smooth
      }
      const current = this.gains[bin]
      const next = current + (target - current) * (target < current ? 0.42 : 0.70)
      this.gains[bin] = next
      enhanced[reIndex] *= next
      enhanced[imIndex] *= next
    }
  }
}

// Насколько глушится верх на щелчке (−22 дБ). Глубже, чем у общего подавителя щелчков:
// здесь под ножом только полоса выше 8 кГц, тело голоса лежит ниже и не задето вовсе.
// В ноль всё равно нельзя — у щелчка и шипящих общий спектр.
const TRANSIENT_GAIN = 0.08
// Постоянные времени огибающих детектора и во сколько раз быстрая должна обогнать
// среднюю. Признак щелчка — СКОРОСТЬ нарастания, а не громкость: «с» и «ш» дают в верхах
// сколько угодно энергии, но разгоняются десятки миллисекунд, и средняя успевает за ними.
// Числа те же, что у отдельного подавителя щелчков, — они проверены живой речью.
const TRANSIENT_FAST_MS = 0.5
const TRANSIENT_MEDIUM_MS = 30
const TRANSIENT_RISE_RATIO = 2.8
// Ниже этого уровня верхней полосы искать нечего.
const TRANSIENT_FLOOR = 0.002
// Удержание: удар по клавише — это не один фронт, а щелчок механизма, стук донышка и
// звон корпуса, вместе десятки миллисекунд.
const TRANSIENT_HOLD_MS = 12
// Приглушение вводится за доли миллисекунды, снимается за ~5 мс.
const TRANSIENT_DOWN = 0.15
const TRANSIENT_UP = 0.004
// Упреждение: детектор смотрит на сигнал, который дойдёт до выхода через 1,33 мс, и
// приглушение успевает встать ДО фронта. Достаётся даром — линия задержки уже есть.
const TRANSIENT_LOOKAHEAD_MS = 1.33

// Белое шипение выше 8 кГц модель физически не видит: эта полоса идёт мимо 16-кГц
// GTCRN. Запоминаем её огибающую в паузах и открываем обратно лишь сигнал, заметно
// выступающий над стационарным полом (обычно «с»/«ш»). Это не жёсткий low-pass:
// полезный верх остаётся, а постоянный шум не распахивается на каждой гласной.
const STATIONARY_ENV_MS = 12
const STATIONARY_FLOOR_UP_MS = 350
const STATIONARY_FLOOR_DOWN_MS = 90
const STATIONARY_GATE_DOWN_MS = 8
const STATIONARY_GATE_UP_MS = 4
const STATIONARY_LEARN_MS = 64
const STATIONARY_GAIN_FLOOR = 0.10

// Верхняя полоса, 8–24 кГц. Модель GTCRN обучена на 16 кГц и всё выше 8 кГц не видит
// вовсе; если отдать наружу только её выход, голос станет глухим, как в телефонной
// трубке, — шипящие и согласные живут как раз там. Поэтому верх идёт мимо модели:
// выделяется вычитанием (high = исходник − то, что забрал низкий путь), выравнивается
// по времени с её выходом и приглушается ровно настолько, насколько модель приглушила
// свой верхний край, — иначе шум, вычищенный снизу, остался бы шипеть сверху.
//
// Одного усиления от модели мало: оно считается по кадру 32 мс и обновляется раз в
// 16 мс, а щелчок мыши длится 1–5 мс и успевает пройти целиком до того, как усиление
// шевельнётся. Пока верх вырезался вместе с полосой, этого не было слышно; вернув
// полосу, мы вернули и верхушки щелчков. Поэтому здесь же — свой детектор фронта,
// работающий на полной частоте 48 кГц.
export class HighBandPath {
  private readonly filter = convolve(
    designLowpass(RESAMPLE_TAPS, RESAMPLE_CUTOFF),
    designLowpass(RESAMPLE_TAPS, RESAMPLE_CUTOFF),
  )
  private readonly center = (this.filter.length - 1) / 2
  private readonly history = new Float32Array(this.filter.length)
  // Разность уже отстаёт на полдлины фильтра, добираем остаток до задержки низкого пути.
  private readonly delay = new Float32Array(LOW_PATH_DELAY - (this.filter.length - 1) / 2)
  private delayPos = 0
  private gain = 1

  // Детектор фронта. Смотрит в линию задержки на TRANSIENT_LOOKAHEAD_MS впереди выхода:
  // сигнал там уже посчитан, до наушников собеседника ещё не дошёл.
  private readonly lookahead = Math.round((TRANSIENT_LOOKAHEAD_MS / 1000) * DEVICE_RATE)
  private readonly fastCoef = 1 - Math.exp(-1 / ((TRANSIENT_FAST_MS / 1000) * DEVICE_RATE))
  private readonly mediumCoef = 1 - Math.exp(-1 / ((TRANSIENT_MEDIUM_MS / 1000) * DEVICE_RATE))
  private readonly holdSamples = Math.round((TRANSIENT_HOLD_MS / 1000) * DEVICE_RATE)
  private fastEnv = 0
  private mediumEnv = 0
  private hold = 0
  private transientGain = 1
  private readonly stationaryEnvCoef = 1 - Math.exp(-1 / ((STATIONARY_ENV_MS / 1000) * DEVICE_RATE))
  private readonly stationaryFloorUpCoef = 1 - Math.exp(-1 / ((STATIONARY_FLOOR_UP_MS / 1000) * DEVICE_RATE))
  private readonly stationaryFloorDownCoef = 1 - Math.exp(-1 / ((STATIONARY_FLOOR_DOWN_MS / 1000) * DEVICE_RATE))
  private readonly stationaryGateDownCoef = 1 - Math.exp(-1 / ((STATIONARY_GATE_DOWN_MS / 1000) * DEVICE_RATE))
  private readonly stationaryGateUpCoef = 1 - Math.exp(-1 / ((STATIONARY_GATE_UP_MS / 1000) * DEVICE_RATE))
  private stationaryEnv = 0
  private stationaryFloor = 0
  private stationaryGain = 1
  private stationaryLearnSamples = 0

  reset(): void {
    this.history.fill(0)
    this.delay.fill(0)
    this.delayPos = 0
    this.gain = 1
    this.fastEnv = 0
    this.mediumEnv = 0
    this.hold = 0
    this.transientGain = 1
    this.stationaryEnv = 0
    this.stationaryFloor = 0
    this.stationaryGain = 1
    this.stationaryLearnSamples = 0
  }

  // Прибавляет верхнюю полосу к уже готовому низу (output той же длины, что input).
  // Усиление между блоками меняется линейно: ступенька в 16 мс слышна как щелчок, а
  // подавитель щелчков, дающий щелчки, — худшее, что можно предложить.
  mixInto(
    input: Float32Array,
    gain: number,
    output: Float32Array,
    nearProbability = 1,
  ): void {
    const taps = this.filter.length
    const from = this.gain
    const step = (gain - from) / input.length
    for (let i = 0; i < input.length; i++) {
      this.history.copyWithin(1, 0, taps - 1)
      this.history[0] = input[i]
      let sum = 0
      for (let k = 0; k < taps; k++) sum += this.history[k] * this.filter[k]
      const high = this.history[this.center] - sum
      const aligned = this.delay[this.delayPos]
      this.delay[this.delayPos] = high
      // Заглядываем вперёд ДО сдвига позиции: чем дальше индекс от выхода, тем свежее
      // там значение.
      const probe = Math.abs(this.delay[(this.delayPos + this.lookahead) % this.delay.length])
      if (++this.delayPos === this.delay.length) this.delayPos = 0

      this.fastEnv += (probe - this.fastEnv) * this.fastCoef
      this.mediumEnv += (probe - this.mediumEnv) * this.mediumCoef
      const rising = this.fastEnv > TRANSIENT_FLOOR && this.fastEnv > this.mediumEnv * TRANSIENT_RISE_RATIO
      if (rising) this.hold = this.holdSamples
      else if (this.hold > 0) this.hold--
      const target = rising || this.hold > 0 ? TRANSIENT_GAIN : 1
      this.transientGain += (target - this.transientGain)
        * (target < this.transientGain ? TRANSIENT_DOWN : TRANSIENT_UP)

      this.stationaryEnv += (probe - this.stationaryEnv) * this.stationaryEnvCoef
      const canLearnStationary = nearProbability < 0.58 || gain < 0.45
      if (canLearnStationary) this.stationaryLearnSamples++
      else this.stationaryLearnSamples = 0
      if (this.stationaryLearnSamples >= (STATIONARY_LEARN_MS / 1000) * DEVICE_RATE) {
        if (this.stationaryFloor <= 1e-8) this.stationaryFloor = this.stationaryEnv
        else {
          this.stationaryFloor += (this.stationaryEnv - this.stationaryFloor)
            * (this.stationaryEnv < this.stationaryFloor
              ? this.stationaryFloorDownCoef
              : this.stationaryFloorUpCoef)
        }
      } else if (this.stationaryFloor > 0 && this.stationaryEnv < this.stationaryFloor * 0.35) {
        this.stationaryFloor += (this.stationaryEnv - this.stationaryFloor) * this.stationaryFloorDownCoef
      }

      let stationaryTarget = 1
      if (this.stationaryFloor > 1e-8) {
        const amount = Math.max(0, Math.min(1,
          (this.stationaryEnv / this.stationaryFloor - 1.15) / 3.35,
        ))
        const smooth = amount * amount * (3 - 2 * amount)
        stationaryTarget = STATIONARY_GAIN_FLOOR + (1 - STATIONARY_GAIN_FLOOR) * smooth
      }
      this.stationaryGain += (stationaryTarget - this.stationaryGain)
        * (stationaryTarget < this.stationaryGain
          ? this.stationaryGateDownCoef
          : this.stationaryGateUpCoef)

      output[i] += aligned * (from + step * (i + 1))
        * this.transientGain * this.stationaryGain
    }
    this.gain = gain
  }
}

// Буфер дрожания между воркетом и Worker'ом. Инференс живёт в Worker, кадры ходят туда и
// обратно через очередь задач основного потока, и приходят они неровно: один тик основного
// потока, съеденный отрисовкой, — и блок опаздывает. Буфер сглаживает эту неровность,
// платя за это задержкой.
//
// Раньше здесь стояло жёстких три блока (48 мс), взятых с запасом «чтобы точно не рвалось».
// Столько нужно далеко не всем: на спокойной машине хватает одного. Поэтому буфер
// адаптивный — начинает с минимума и подрастает РОВНО у того, у кого рвётся, а не у всех
// сразу.
//
// Подъём асимметричен спуску, и это осознанно. Разрыв слышен сразу, поэтому наверх буфер
// идёт по первому же опустошению. Вниз — осторожно: отдать накопленную задержку можно
// только выбросив из очереди целый блок, а посреди речи это щелчок. Поэтому спуск
// разрешён лишь в ПАУЗЕ — когда и уже отданный квант, и следующий блок в очереди тихие
// (нейросетевой шумодав обнуляет паузы почти в ноль): стык тишина→тишина неслышен, а
// «съеденные» 10 мс — это ровно лишняя задержка, накопленная разовым джиттером на старте
// (прогрев onnx), которая без этого висела бы весь звонок. Так буфер держит задержку по
// текущему состоянию машины, а не по худшей секунде за весь разговор.
export class JitterBuffer {
  private readonly queue: Float32Array[] = []
  private current: Float32Array | null = null
  private currentRead = 0
  private playing = false
  private target: number
  // Сколько квантов подряд отдано без разрыва с последнего спуска. Спуск разрешаем
  // только после длинной ровной серии — один-два опоздавших блока задержку не роняют.
  private cleanReads = 0

  // Порог тишины для безопасного спуска (пик по модулю). Пауза после нейросети — почти
  // цифровой ноль; комфортный шум подмешивается позже и в этот буфер не попадает.
  private static readonly SILENCE_PEAK = 1e-3
  // Ждём ровной выдачи перед каждым шагом вниз. Спуск идёт по блоку за раз, поэтому
  // 40→20 мс отдаются за пару таких окон, встретив пару речевых пауз.
  private static readonly RECOVER_AFTER_READS = 400

  constructor(
    private readonly minBlocks = 1,
    private readonly maxBlocks = 4,
    // Потолок очереди: если основной поток надолго встал, а потом отдал всё разом,
    // копить эту гору нельзя — она превратится в постоянную задержку.
    private readonly capacity = 12,
  ) {
    this.target = minBlocks
  }

  // Сколько блоков буфер сейчас держит перед выдачей — та самая задержка, в блоках.
  get targetBlocks(): number {
    return this.target
  }

  reset(): void {
    this.queue.length = 0
    this.current = null
    this.currentRead = 0
    this.playing = false
    this.target = this.minBlocks
    this.cleanReads = 0
  }

  push(block: Float32Array): void {
    this.queue.push(block)
    // Переполнение — роняем самое старое: свежий звук важнее полного.
    while (this.queue.length > this.capacity) this.queue.shift()
    if (!this.playing && this.queue.length >= this.target) this.playing = true
  }

  // Заполняет output готовым звуком. Пока буфер не набрался — тишина: выдавать обрывки
  // хуже, чем промолчать. Возвращает false, если в этот раз выдать было нечего.
  read(output: Float32Array): boolean {
    if (!this.playing) {
      output.fill(0)
      return false
    }
    for (let i = 0; i < output.length; i++) {
      if (!this.current || this.currentRead >= this.current.length) {
        this.current = this.queue.shift() ?? null
        this.currentRead = 0
      }
      if (!this.current) {
        // Опустели посреди выдачи — это и есть разрыв, который слышно. Ждём, пока
        // наберётся заново, и в следующий раз держим на блок больше.
        this.playing = false
        this.cleanReads = 0
        if (this.target < this.maxBlocks) this.target++
        output.fill(0, i)
        return false
      }
      output[i] = this.current[this.currentRead++]
    }
    this.cleanReads++
    this.maybeReclaim(output)
    return true
  }

  // Спуск задержки без щелчка: только в паузе и только после ровной серии. Условия
  // намеренно строгие — лучше не отдать 10 мс, чем отдать их разрывом на речи.
  private maybeReclaim(justPlayed: Float32Array): void {
    if (this.target <= this.minBlocks) return
    if (this.cleanReads < JitterBuffer.RECOVER_AFTER_READS) return
    // Оставляем запас: роняем следующий блок только если за ним есть ещё один, иначе
    // сами устроили бы опустошение на ближайшем чтении.
    if (this.queue.length < 2) return
    const head = this.queue[0]
    if (!head) return
    if (JitterBuffer.peak(justPlayed) >= JitterBuffer.SILENCE_PEAK) return
    if (JitterBuffer.peak(head) >= JitterBuffer.SILENCE_PEAK) return
    // И отданный квант, и выбрасываемый блок — тишина: стык неслышен. Снимаем один блок
    // задержки и опускаем цель, чтобы она не набралась обратно на той же ровной подаче.
    this.queue.shift()
    this.target--
    this.cleanReads = 0
  }

  private static peak(block: Float32Array): number {
    let max = 0
    for (let i = 0; i < block.length; i++) {
      const a = block[i] < 0 ? -block[i] : block[i]
      if (a > max) max = a
    }
    return max
  }
}
