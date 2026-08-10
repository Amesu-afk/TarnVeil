import { describe, expect, it } from 'vitest'
import {
  ClickSuppressor,
  clickSuppressorLookaheadMs,
  type ClickSuppressionStrength,
} from './clickSuppression'

const RATE = 48000

function run(input: Float32Array, strength: ClickSuppressionStrength = 'balanced'): Float32Array {
  const suppressor = new ClickSuppressor(RATE, strength)
  const output = new Float32Array(input.length)
  // Кусками по 128 сэмплов — ровно так, как узел зовут из Web Audio.
  for (let offset = 0; offset < input.length; offset += 128) {
    const size = Math.min(128, input.length - offset)
    suppressor.process(input.subarray(offset, offset + size), output.subarray(offset, offset + size))
  }
  return output
}

function runWithInputHint(
  input: Float32Array,
  hintAt: number,
  strength: ClickSuppressionStrength = 'strong',
  kind: 'pointer' | 'keyboard' = 'keyboard',
): Float32Array {
  const suppressor = new ClickSuppressor(RATE, strength)
  const output = new Float32Array(input.length)
  for (let offset = 0; offset < input.length; offset += 128) {
    const size = Math.min(128, input.length - offset)
    if (hintAt >= offset && hintAt < offset + size) suppressor.hintInputNoise(kind)
    suppressor.process(input.subarray(offset, offset + size), output.subarray(offset, offset + size))
  }
  return output
}

function rms(data: Float32Array, from = 0, to = data.length): number {
  let sum = 0
  for (let i = from; i < to; i++) sum += data[i] * data[i]
  return Math.sqrt(sum / (to - from))
}

function peak(data: Float32Array, from = 0, to = data.length): number {
  let max = 0
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(data[i]))
  return max
}

function differenceRms(
  left: Float32Array,
  right: Float32Array,
  leftFrom: number,
  rightFrom: number,
  length: number,
): number {
  let sum = 0
  for (let i = 0; i < length; i++) {
    const difference = left[leftFrom + i] - right[rightFrom + i]
    sum += difference * difference
  }
  return Math.sqrt(sum / length)
}

function seconds(value: number): number {
  return Math.round(value * RATE)
}

function lookahead(strength: ClickSuppressionStrength): number {
  return seconds(clickSuppressorLookaheadMs(strength) / 1000)
}

// Детерминированный шум вместо Math.random(): щелчок из случайных отсчётов иногда
// выходил недостаточно резким, и тест падал примерно в каждом втором прогоне. Тест,
// который случайно краснеет, обесценивает весь набор — от него перестают ждать правды.
function noiseSource(seed = 1): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return (state / 2147483648) - 1
  }
}

// «Голос»: низкая основа плюс немного верха — примерно так выглядит гласный.
function voice(length: number): Float32Array {
  const data = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const t = i / RATE
    data[i] = 0.25 * Math.sin(2 * Math.PI * 180 * t) + 0.06 * Math.sin(2 * Math.PI * 2400 * t)
  }
  return data
}

describe('подавитель щелчков', () => {
  it('не трогает ровный голос', () => {
    const input = voice(seconds(0.5))
    const output = run(input)
    const strongOutput = run(input, 'strong')
    // Сравниваем со сдвигом на упреждение (1,33 мс), иначе сравнивали бы разные фазы.
    const shift = Math.round(0.00133 * RATE)
    const before = rms(input, seconds(0.2), seconds(0.4))
    const after = rms(output, seconds(0.2) + shift, seconds(0.4) + shift)
    expect(after / before).toBeGreaterThan(0.97)
    expect(rms(strongOutput, seconds(0.2) + shift, seconds(0.4) + shift) / before).toBeGreaterThan(0.95)
  })

  it('срезает щелчок посреди речи', () => {
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.3)
    // Удар по клавише: несколько миллисекунд затухающего широкополосного всплеска.
    for (let i = 0; i < seconds(0.004); i++) {
      input[clickAt + i] += 0.9 * Math.exp(-i / seconds(0.001)) * Math.sin(2 * Math.PI * 6000 * (i / RATE))
    }
    const output = run(input)
    // Выход отстаёт на упреждение — иначе сравнивали бы щелчок с тем, что было до него.
    const shift = Math.round(0.00133 * RATE)
    const window: [number, number] = [clickAt + shift, clickAt + shift + seconds(0.004)]
    // Под речью цель не «задавить в пол» (тело голоса мы не трогаем), а «чтобы щелчок
    // не торчал»: сравниваем с тем же голосом, но без удара.
    const withoutClick = run(voice(seconds(0.5)))
    expect(peak(output, ...window)).toBeLessThan(peak(withoutClick, ...window) * 1.25)
    // Для масштаба: во входе удар возвышался над голосом почти втрое.
    expect(peak(input, clickAt, clickAt + seconds(0.004)))
      .toBeGreaterThan(peak(withoutClick, ...window) * 2.5)

    // Голос вокруг щелчка остаётся: проверяем участок через 50 мс после него.
    const tailBefore = rms(input, clickAt + seconds(0.05), clickAt + seconds(0.15))
    const tailAfter = rms(output, clickAt + seconds(0.05), clickAt + seconds(0.15))
    expect(tailAfter / tailBefore).toBeGreaterThan(0.95)
  })

  it('в сильном режиме глубже давит щелчок вместе с низким током под речью', () => {
    const noise = noiseSource(7)
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.006); i++) {
      const envelope = Math.exp(-i / seconds(0.0015))
      input[clickAt + i] += envelope * (
        0.55 * noise() + 0.45 * Math.sin(2 * Math.PI * 700 * (i / RATE))
      )
    }
    const balanced = run(input, 'balanced')
    const strong = runWithInputHint(input, clickAt)
    const balancedFrom = clickAt + lookahead('balanced')
    const strongFrom = clickAt + lookahead('strong')
    expect(rms(strong, strongFrom, strongFrom + seconds(0.012)))
      .toBeLessThan(rms(balanced, balancedFrom, balancedFrom + seconds(0.012)) * 0.85)

    // После короткого удержания профиль обязан полностью отпустить голос.
    const balancedTail = balancedFrom + seconds(0.04)
    const strongTail = strongFrom + seconds(0.04)
    expect(
      rms(strong, strongTail, strongTail + seconds(0.1))
      / rms(balanced, balancedTail, balancedTail + seconds(0.1)),
    ).toBeGreaterThan(0.97)
  })

  it('в умном профиле заметнее balanced давит подтверждённую клавишу под речью', () => {
    const noise = noiseSource(11)
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.008); i++) {
      const envelope = Math.exp(-i / seconds(0.002))
      input[clickAt + i] += envelope * (0.45 * noise() + 0.35 * Math.sin(2 * Math.PI * 650 * (i / RATE)))
    }
    const balanced = runWithInputHint(input, clickAt, 'balanced')
    const smart = runWithInputHint(input, clickAt, 'smart')
    const balancedFrom = clickAt + lookahead('balanced')
    const smartFrom = clickAt + lookahead('smart')
    expect(rms(smart, smartFrom, smartFrom + seconds(0.018)))
      .toBeLessThan(rms(balanced, balancedFrom, balancedFrom + seconds(0.018)) * 0.82)

    const balancedTail = balancedFrom + seconds(0.05)
    const smartTail = smartFrom + seconds(0.05)
    expect(rms(smart, smartTail, smartTail + seconds(0.1)) / rms(balanced, balancedTail, balancedTail + seconds(0.1)))
      .toBeGreaterThan(0.97)
  })

  it('в умном профиле глубоко убирает подтверждённый клик мыши под речью', () => {
    const noise = noiseSource(23)
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.006); i++) {
      const envelope = Math.exp(-i / seconds(0.0015))
      input[clickAt + i] += envelope * (0.45 * noise() + 0.35 * Math.sin(2 * Math.PI * 850 * (i / RATE)))
    }
    const unhinted = run(input, 'smart')
    // Событие интерфейса может прийти раньше звука из-за буфера аудиозахвата.
    const hinted = runWithInputHint(input, clickAt - seconds(0.025), 'smart', 'pointer')
    const from = clickAt + lookahead('smart')
    const to = from + seconds(0.016)
    // В RMS окна входит и сам голос, поэтому абсолютный предел здесь не ноль. Даже с
    // этим полом подтверждённая мышь должна убрать не меньше 30% общей энергии окна.
    expect(rms(hinted, from, to)).toBeLessThan(rms(unhinted, from, to) * 0.70)

    const clean = run(voice(seconds(0.5)), 'smart')
    const tail = from + seconds(0.04)
    expect(rms(hinted, tail, tail + seconds(0.08)) / rms(clean, tail, tail + seconds(0.08)))
      .toBeGreaterThan(0.96)
  })

  it('в умном профиле бесшумная мышь не делает провал в слове', () => {
    const input = voice(seconds(0.5))
    const clean = run(input, 'smart')
    const hinted = runWithInputHint(input, seconds(0.25), 'smart', 'pointer')
    const from = seconds(0.25) + lookahead('smart')
    expect(rms(hinted, from, from + seconds(0.08)) / rms(clean, from, from + seconds(0.08)))
      .toBeGreaterThan(0.995)
  })

  it('в умном профиле акустически найденная мышь тише даже без pointer-подсказки', () => {
    const noise = noiseSource(29)
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.004); i++) {
      const envelope = Math.exp(-i / seconds(0.0008))
      input[clickAt + i] += envelope * (0.6 * noise() + 0.25 * Math.sin(2 * Math.PI * 900 * (i / RATE)))
    }
    const balanced = run(input, 'balanced')
    const smart = run(input, 'smart')
    const balancedFrom = clickAt + lookahead('balanced')
    const smartFrom = clickAt + lookahead('smart')
    expect(rms(smart, smartFrom, smartFrom + seconds(0.014)))
      .toBeLessThan(rms(balanced, balancedFrom, balancedFrom + seconds(0.014)) * 0.72)
  })

  it('в умном профиле находит негромкую мышь на фоне громкого голоса', () => {
    const noise = noiseSource(31)
    const length = seconds(0.5)
    const clean = new Float32Array(length)
    for (let i = 0; i < length; i++) {
      const t = i / RATE
      clean[i] = 0.46 * Math.sin(2 * Math.PI * 180 * t)
        + 0.16 * Math.sin(2 * Math.PI * 900 * t)
        + 0.10 * Math.sin(2 * Math.PI * 2600 * t)
    }
    const withClick = Float32Array.from(clean)
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.004); i++) {
      withClick[clickAt + i] += 0.32 * Math.exp(-i / seconds(0.0008)) * noise()
    }
    const output = run(withClick, 'smart')
    const cleanOutput = run(clean, 'smart')
    const shift = lookahead('smart')
    const window = seconds(0.014)
    const inputDifference = differenceRms(withClick, clean, clickAt, clickAt, window)
    const outputDifference = differenceRms(
      output,
      cleanOutput,
      clickAt + shift,
      clickAt + shift,
      window,
    )
    expect(outputDifference).toBeLessThan(inputDifference * 0.72)
  })

  it('точная подсказка ввода срабатывает без анализа содержимого клавиши', () => {
    const suppressor = new ClickSuppressor(RATE, 'strong')
    const input = voice(seconds(0.4))
    const output = new Float32Array(input.length)
    const warmup = seconds(0.2)
    for (let offset = 0; offset < warmup; offset += 128) {
      suppressor.process(input.subarray(offset, offset + 128), output.subarray(offset, offset + 128))
    }
    const before = suppressor.detections
    suppressor.hintInputNoise('keyboard')
    suppressor.process(
      input.subarray(warmup, warmup + 128),
      output.subarray(warmup, warmup + 128),
    )
    expect(suppressor.detections).toBe(before + 1)
  })

  it('по точной подсказке глубже давит низкий ток клавиши под речью', () => {
    const noise = noiseSource(19)
    const cleanVoice = voice(seconds(0.5))
    const withKeyboard = Float32Array.from(cleanVoice)
    const keyAt = seconds(0.3)
    for (let i = 0; i < seconds(0.012); i++) {
      const envelope = Math.exp(-i / seconds(0.0035))
      withKeyboard[keyAt + i] += envelope * (
        0.38 * Math.sin(2 * Math.PI * 650 * (i / RATE)) + 0.16 * noise()
      )
    }

    const hinted = runWithInputHint(withKeyboard, keyAt, 'balanced', 'keyboard')
    const unhinted = run(withKeyboard, 'balanced')
    const from = keyAt + lookahead('balanced')
    const to = from + seconds(0.018)
    expect(rms(hinted, from, to)).toBeLessThan(rms(unhinted, from, to) * 0.72)

    // Короткое подавление не должно тянуться за клавишей и портить продолжение слова.
    const tailFrom = from + seconds(0.05)
    const clean = run(cleanVoice, 'balanced')
    expect(rms(hinted, tailFrom, tailFrom + seconds(0.08))
      / rms(clean, tailFrom, tailFrom + seconds(0.08))).toBeGreaterThan(0.96)
  })

  // Из живой проверки: «щёлкаешь мышкой — режет звук, проглатываются слова». Съесть
  // слово может только провал по всей полосе, поэтому под речью он запрещён — под ней
  // работает лишь верхняя полоса, а тело голоса не трогается вовсе.
  it('не проглатывает слово из-за клика мышью', () => {
    const noise = noiseSource()
    const input = voice(seconds(0.5))
    const clickAt = seconds(0.25)
    // Клик мыши: короткий и тише удара по клавише, но такой же резкий.
    for (let i = 0; i < seconds(0.002); i++) {
      input[clickAt + i] += 0.35 * Math.exp(-i / seconds(0.0006)) * (noise())
    }
    const output = run(input)
    const shift = Math.round(0.00133 * RATE)
    // Слово продолжается — весь следующий за кликом кусок речи должен уцелеть.
    const from = clickAt + shift
    const to = clickAt + shift + seconds(0.05)
    expect(rms(output, from, to) / rms(input, clickAt, clickAt + seconds(0.05))).toBeGreaterThan(0.9)
  })

  // Зато в паузе, когда голоса нет, щелчок давится целиком — вместе с низким «током».
  it('в паузе давит щелчок по всей полосе', () => {
    const noise = noiseSource()
    const input = new Float32Array(seconds(0.3))
    const clickAt = seconds(0.2)
    for (let i = 0; i < seconds(0.004); i++) {
      input[clickAt + i] = 0.6 * Math.exp(-i / seconds(0.001)) * (noise())
    }
    const output = run(input)
    const shift = Math.round(0.00133 * RATE)
    const inputPeak = peak(input, clickAt, clickAt + seconds(0.004))
    const outputPeak = peak(output, clickAt + shift, clickAt + shift + seconds(0.004))
    expect(outputPeak / inputPeak).toBeLessThan(0.2)

    // Удержание: хвост удара (стук донышка, звон корпуса) тоже остаётся внизу — именно
    // он выходил наружу и слышался как «клава пробивается».
    const tailFrom = clickAt + shift + seconds(0.005)
    const tailTo = clickAt + shift + seconds(0.012)
    expect(peak(output, tailFrom, tailTo)).toBeLessThan(inputPeak * 0.2)
  })

  // Из живой проверки: «пробивается под речью». Модельный голос выше — две синусоиды, и
  // верхняя полоса под ним почти пуста; настоящая речь держит верх поднятым постоянно, и
  // щелчку не хватало перевеса над средней огибающей. Здесь голос ближе к живому:
  // гармоники плюс постоянное дыхание в верхах.
  it('срезает щелчок под речью с богатым верхом', () => {
    const noise = noiseSource()
    const length = seconds(0.5)
    const loud = new Float32Array(length)
    for (let i = 0; i < length; i++) {
      const t = i / RATE
      loud[i] = 0.25 * Math.sin(2 * Math.PI * 180 * t)
        + 0.12 * Math.sin(2 * Math.PI * 900 * t)
        + 0.09 * Math.sin(2 * Math.PI * 2400 * t)
        + 0.07 * Math.sin(2 * Math.PI * 5200 * t)
        + 0.05 * Math.sin(2 * Math.PI * 9000 * t)
    }
    const withClick = Float32Array.from(loud)
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.002); i++) {
      // Клик мыши: короткий широкополосный удар, лишь вдвое громче голоса.
      withClick[clickAt + i] += 0.5 * Math.exp(-i / seconds(0.0006)) * (noise())
    }
    const output = run(withClick)
    const clean = run(loud)
    const shift = Math.round(0.00133 * RATE)
    const window: [number, number] = [clickAt + shift, clickAt + shift + seconds(0.004)]
    // Щелчок не должен торчать над голосом: сравниваем с тем же голосом без удара.
    expect(peak(output, ...window)).toBeLessThan(peak(clean, ...window) * 1.3)
    // И сам голос при этом остаётся — проверяем участок сразу после удержания.
    const from = clickAt + shift + seconds(0.02)
    const to = from + seconds(0.1)
    expect(rms(output, from, to) / rms(clean, from, to)).toBeGreaterThan(0.9)
  })

  // Главный риск подавителя: спутать щелчок с шипящим и съесть согласные. У «с»/«ш»
  // верха сколько угодно, но нарастает он десятки миллисекунд, а не одну.
  it('не съедает шипящий согласный', () => {
    const noise = noiseSource()
    const length = seconds(0.4)
    const input = voice(length)
    const start = seconds(0.15)
    const ramp = seconds(0.03)
    for (let i = start; i < start + seconds(0.12); i++) {
      // Плавный выход на полку — так разгоняется настоящий «с».
      const envelope = Math.min(1, (i - start) / ramp)
      input[i] += 0.35 * envelope * (noise())
    }
    const output = run(input)
    const from = start + ramp
    const to = start + seconds(0.1)
    expect(rms(output, from, to) / rms(input, from, to)).toBeGreaterThan(0.8)
  })

  // Счётчик — обратная связь для настроек: он отвечает на вопрос «детектор вообще
  // сработал?». Считать он обязан ЩЕЛЧКИ, а не отсчёты под приглушением, иначе один
  // удар выглядел бы как сотни.
  it('считает щелчки, а не отсчёты под приглушением', () => {
    const suppressor = new ClickSuppressor(RATE)
    const input = voice(seconds(0.5))
    for (const at of [seconds(0.1), seconds(0.3)]) {
      // Удар с МГНОВЕННЫМ фронтом, а не пакет случайного шума. Разница принципиальная и
      // видна в замере: у шумового пакета фронт размазан случайностью, и по резкости он
      // выходил слабее обычных всплесков живой речи (2,5× против 3× у неё) — детектор
      // законно его игнорировал, а тест требовал обратного. Настоящий щелчок начинается
      // сразу с максимума, потому и слышен как удар.
      for (let i = 0; i < seconds(0.002); i++) {
        input[at + i] += 0.7 * Math.exp(-i / seconds(0.0004)) * Math.cos((2 * Math.PI * 7000 * i) / RATE)
      }
    }
    const out = new Float32Array(input.length)
    for (let o = 0; o < input.length; o += 128) {
      const n = Math.min(128, input.length - o)
      suppressor.process(input.subarray(o, o + n), out.subarray(o, o + n))
    }
    // Два удара — единицы срабатываний, а не тысячи. Точное число не фиксируем: у щелчка
    // есть хвост, и детектор законно может поймать его отдельно.
    expect(suppressor.detections).toBeGreaterThanOrEqual(2)
    expect(suppressor.detections).toBeLessThan(20)
  })

  // На установившейся речи детектор обязан молчать — иначе счётчик в настройках будет
  // врать, а приглушение висеть на голосе. Самое начало не считаем: сигнал там включается
  // из тишины скачком, и это настоящий фронт, поймать его правильно.
  it('на ровном голосе не срабатывает после разгона', () => {
    const suppressor = new ClickSuppressor(RATE)
    const input = voice(seconds(0.5))
    const out = new Float32Array(input.length)
    const warmup = seconds(0.1)
    let afterWarmup = -1
    for (let o = 0; o < input.length; o += 128) {
      const n = Math.min(128, input.length - o)
      suppressor.process(input.subarray(o, o + n), out.subarray(o, o + n))
      if (afterWarmup < 0 && o >= warmup) afterWarmup = suppressor.detections
    }
    expect(suppressor.detections).toBe(afterWarmup)
  })

  // Страховка против погони за красивым счётчиком. Один раз я уже поднял порог так, что
  // ложные срабатывания упали в семь раз, — а вместе с ними перестали ловиться и НАСТОЯЩИЕ
  // щелчки, что тут же услышал человек: «сейчас очень сильно звуки слышны». Ложное
  // срабатывание стоит 12 мс приглушения верха и неслышно (замер: 0,5% времени речи),
  // пропущенный щелчок слышен всегда. Поэтому здесь щелчок НЕЯРКИЙ — шумовой пакет с
  // размазанным фронтом, а не идеальный удар: он обязан давиться тоже.
  it('давит неяркий щелчок, а не только резкий удар', () => {
    const noise = noiseSource()
    const base = voice(seconds(0.5))
    const withClick = Float32Array.from(base)
    const clickAt = seconds(0.3)
    for (let i = 0; i < seconds(0.002); i++) {
      withClick[clickAt + i] += 0.6 * Math.exp(-i / seconds(0.0006)) * noise()
    }
    const shift = Math.round(0.00133 * RATE)
    const window: [number, number] = [clickAt + shift, clickAt + shift + seconds(0.004)]
    const outClick = peak(run(withClick), ...window)
    const outClean = peak(run(base), ...window)
    const inClick = peak(withClick, clickAt, clickAt + seconds(0.004))
    const inClean = peak(base, clickAt, clickAt + seconds(0.004))
    // На входе щелчок торчал над голосом — на выходе торчать не должен.
    expect(inClick / inClean).toBeGreaterThan(1.2)
    expect(outClick / outClean).toBeLessThan(inClick / inClean * 0.8)
  })

  // Регрессия из живой проверки: «счётчик растёт, даже когда я говорю и не щёлкаю, и
  // очень быстро». Речь импульсна по своей природе — гортанные импульсы каждые 5–10 мс, —
  // и детектор, сравнивавший пик со СРЕДНИМ, ловил сам голос. Здесь модель такой речи:
  // импульсы с периодом 8 мс, у которых пики втрое выше среднего.
  it('не срабатывает на импульсной природе речи', () => {
    const length = seconds(0.6)
    const input = new Float32Array(length)
    const period = seconds(0.008)
    for (let i = 0; i < length; i++) {
      // Гортанный импульс: резкий фронт и затухание, плюс форманта в верхней полосе.
      const phase = i % period
      const pulse = Math.exp(-phase / seconds(0.0008))
      input[i] = 0.4 * pulse * Math.sin((2 * Math.PI * 2600 * i) / RATE)
        + 0.25 * Math.sin((2 * Math.PI * 180 * i) / RATE)
    }
    for (const strength of ['balanced', 'smart', 'strong'] satisfies ClickSuppressionStrength[]) {
      const suppressor = new ClickSuppressor(RATE, strength)
      const out = new Float32Array(length)
      const warmup = seconds(0.15)
      let afterWarmup = -1
      for (let o = 0; o < length; o += 128) {
        const n = Math.min(128, length - o)
        suppressor.process(input.subarray(o, o + n), out.subarray(o, o + n))
        if (afterWarmup < 0 && o >= warmup) afterWarmup = suppressor.detections
      }
      // В strong этот тест особенно важен: фильтр стоит перед DeepFilterNet и видит
      // сырой импульсный голос, который раньше накручивал счётчик без мыши.
      const perSecond = (suppressor.detections - afterWarmup) / 0.45
      expect(perSecond).toBeLessThan(3)
    }
  })

  it('после reset не тянет состояние прошлого разговора', () => {
    const suppressor = new ClickSuppressor(RATE)
    const loud = new Float32Array(4096).fill(0.5)
    const out = new Float32Array(4096)
    suppressor.process(loud, out)
    suppressor.reset()
    const silence = new Float32Array(4096)
    suppressor.process(silence, out)
    expect(peak(out)).toBe(0)
  })
})
