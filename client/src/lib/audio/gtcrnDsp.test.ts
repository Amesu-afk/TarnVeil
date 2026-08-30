import { describe, expect, it } from 'vitest'
import {
  BINS,
  BLOCK_48K,
  Downsampler,
  Fft,
  FRAME,
  HighBandPath,
  HOP,
  JitterBuffer,
  LOW_PATH_DELAY,
  RATE_RATIO,
  ResidualNoisePostFilter,
  StftFramer,
  Upsampler,
  sqrtHannWindow,
} from './gtcrnDsp'

const rms = (d: Float32Array, from = 0, to = d.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += d[i] * d[i]
  return Math.sqrt(sum / (to - from))
}

function tone(length: number, hz: number, rate: number, amplitude = 0.5): Float32Array {
  const data = new Float32Array(length)
  for (let i = 0; i < length; i++) data[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return data
}

describe('БПФ', () => {
  it('прямое и обратное преобразование возвращают исходный сигнал', () => {
    const fft = new Fft(64)
    const source = tone(64, 3, 64)
    const re = Float32Array.from(source)
    const im = new Float32Array(64)
    fft.transform(re, im)
    fft.transform(re, im, true)
    for (let i = 0; i < 64; i++) expect(re[i] / 64).toBeCloseTo(source[i], 5)
  })

  it('находит частоту одиночного тона', () => {
    const fft = new Fft(64)
    const re = Float32Array.from(tone(64, 8, 64))
    const im = new Float32Array(64)
    fft.transform(re, im)
    let loudest = 0
    let loudestBin = 0
    for (let bin = 1; bin < 32; bin++) {
      const magnitude = Math.hypot(re[bin], im[bin])
      if (magnitude > loudest) {
        loudest = magnitude
        loudestBin = bin
      }
    }
    expect(loudestBin).toBe(8)
  })
})

// Корень из окна Ханна берётся дважды — на анализе и на синтезе. В сумме по шагу HOP
// это обязано давать ровно единицу, иначе склейка даст пульсацию громкости.
describe('окно анализа-синтеза', () => {
  it('на 50-процентном перекрытии складывается в единицу', () => {
    const window = sqrtHannWindow(FRAME)
    for (let i = 0; i < HOP; i++) {
      expect(window[i] ** 2 + window[i + HOP] ** 2).toBeCloseTo(1, 5)
    }
  })
})

describe('STFT с перекрытием-сложением', () => {
  // Без модели посередине конвейер обязан быть прозрачным: что вошло, то и вышло,
  // с задержкой в один кадр. Если это не так, виноват не GTCRN, а обвязка.
  it('без обработки восстанавливает сигнал', () => {
    const framer = new StftFramer()
    const source = tone(HOP * 40, 400, 16000)
    const restored = new Float32Array(source.length)
    const spectrum = new Float32Array(BINS * 2)
    const block = new Float32Array(HOP)
    for (let offset = 0; offset + HOP <= source.length; offset += HOP) {
      framer.analyze(source.subarray(offset, offset + HOP), spectrum)
      framer.synthesize(spectrum, block)
      restored.set(block, offset)
    }
    // Задержка ровно на кадр: сравниваем с исходником со сдвигом.
    const from = FRAME
    const to = source.length - FRAME
    for (let i = from; i < to; i++) {
      expect(restored[i]).toBeCloseTo(source[i - HOP], 3)
    }
  })
})

describe('передискретизация 48↔16 кГц', () => {
  it('блок обмена — ровно один шаг STFT', () => {
    expect(BLOCK_48K).toBe(HOP * RATE_RATIO)
    expect(BLOCK_48K / RATE_RATIO).toBe(HOP)
  })

  it('проносит речевую частоту туда и обратно', () => {
    const source = tone(BLOCK_48K * 30, 500, 48000)
    const down = new Float32Array(source.length / RATE_RATIO)
    const up = new Float32Array(source.length)
    new Downsampler().process(source, down)
    new Upsampler().process(down, up)
    // Хвосты отбрасываем: там ещё переходный процесс фильтров.
    const from = 2000
    const to = source.length - 2000
    expect(rms(up, from, to) / rms(source, from, to)).toBeGreaterThan(0.9)
  })

  // Главное свойство прореживания: то, что выше половины частоты модели, обязано быть
  // убрано ДО прореживания, иначе оно завернётся в полосу как посторонний тон.
  it('давит частоту выше 8 кГц вместо заворота в полосу', () => {
    const source = tone(BLOCK_48K * 30, 11000, 48000)
    const down = new Float32Array(source.length / RATE_RATIO)
    new Downsampler().process(source, down)
    const from = 500
    const to = down.length - 500
    expect(rms(down, from, to) / rms(source, 1500, source.length - 1500)).toBeLessThan(0.05)
  })
})

// Прогон через весь низкий путь без модели: прореживание → STFT → интерполяция. Модель
// в этой цепочке ничего не двигает во времени, поэтому именно здесь измеряется задержка,
// с которой обязана совпасть верхняя полоса.
function lowPath(source: Float32Array): Float32Array {
  const down = new Downsampler()
  const up = new Upsampler()
  const framer = new StftFramer()
  const modelBlock = new Float32Array(HOP)
  const spectrum = new Float32Array(BINS * 2)
  const chunk = new Float32Array(BLOCK_48K)
  const out = new Float32Array(source.length)
  for (let offset = 0; offset + BLOCK_48K <= source.length; offset += BLOCK_48K) {
    down.process(source.subarray(offset, offset + BLOCK_48K), modelBlock)
    framer.analyze(modelBlock, spectrum)
    framer.synthesize(spectrum, modelBlock)
    up.process(modelBlock, chunk)
    out.set(chunk, offset)
  }
  return out
}

// Обе полосы вместе, как их складывает Worker: низ через модель (здесь — насквозь),
// верх мимо неё с заданным усилением.
function bothBands(source: Float32Array, gain: number): Float32Array {
  const down = new Downsampler()
  const up = new Upsampler()
  const framer = new StftFramer()
  const high = new HighBandPath()
  const modelBlock = new Float32Array(HOP)
  const spectrum = new Float32Array(BINS * 2)
  const chunk = new Float32Array(BLOCK_48K)
  const out = new Float32Array(source.length)
  for (let offset = 0; offset + BLOCK_48K <= source.length; offset += BLOCK_48K) {
    const input = source.subarray(offset, offset + BLOCK_48K)
    down.process(input, modelBlock)
    framer.analyze(modelBlock, spectrum)
    framer.synthesize(spectrum, modelBlock)
    up.process(modelBlock, chunk)
    high.mixInto(input, gain, chunk)
    out.set(chunk, offset)
  }
  return out
}

describe('постфильтр остаточного стационарного шума', () => {
  it('запоминает белый остаток в паузе и не открывает его вместе с речью', () => {
    const filter = new ResidualNoisePostFilter()
    for (let frame = 0; frame < 80; frame++) {
      const mixture = new Float32Array(BINS * 2)
      const enhanced = new Float32Array(BINS * 2)
      for (let bin = 2; bin < BINS; bin++) {
        mixture[bin * 2] = 0.08
        enhanced[bin * 2] = 0.02
      }
      filter.process(mixture, enhanced, 0.2)
    }

    let lastNoise = 0
    let lastVoice = 0
    for (let frame = 0; frame < 4; frame++) {
      const mixture = new Float32Array(BINS * 2)
      const enhanced = new Float32Array(BINS * 2)
      for (let bin = 2; bin < BINS; bin++) {
        mixture[bin * 2] = 0.08
        enhanced[bin * 2] = 0.02
      }
      // Сильная гармоника ближней речи поверх того же остаточного пола.
      enhanced[320] = 0.22
      mixture[320] = 0.24
      filter.process(mixture, enhanced, 0.9)
      lastNoise = enhanced[400]
      lastVoice = enhanced[320]
    }
    expect(Math.abs(lastNoise) / 0.02).toBeLessThan(0.2)
    expect(Math.abs(lastVoice) / 0.22).toBeGreaterThan(0.95)
  })

  it('не учит близкий голос как шум, если до него не было шумовой паузы', () => {
    const filter = new ResidualNoisePostFilter()
    for (let frame = 0; frame < 20; frame++) {
      const mixture = new Float32Array(BINS * 2)
      const enhanced = new Float32Array(BINS * 2)
      mixture[320] = 0.2
      enhanced[320] = 0.2
      filter.process(mixture, enhanced, 0.95)
      expect(enhanced[320]).toBeCloseTo(0.2, 6)
    }
  })

  it('никогда не принимает тихое тело речи до 4 кГц за остаточный шум', () => {
    const filter = new ResidualNoisePostFilter()
    for (let frame = 0; frame < 30; frame++) {
      const mixture = new Float32Array(BINS * 2)
      const enhanced = new Float32Array(BINS * 2)
      // Bin 40 ≈ 1,25 кГц: тихая форманта, которую near-field ошибочно оценил низко.
      mixture[80] = 0.04
      enhanced[80] = 0.012
      filter.process(mixture, enhanced, 0.2)
      expect(enhanced[80]).toBeCloseTo(0.012, 6)
    }
  })
})

describe('верхняя полоса мимо модели', () => {
  // Задержка низкого пути — не оценка, а константа, по которой выравнивается верх.
  // Разъедься она хоть на пару отсчётов, полосы начнут вычитаться друг из друга на
  // стыке, и «починка» звука обернётся ямой в верхах.
  it('совпадает с замеренной задержкой низкого пути', () => {
    const total = BLOCK_48K * 40
    const source = new Float32Array(total)
    const impulseAt = BLOCK_48K * 10
    source[impulseAt] = 1
    const out = lowPath(source)
    let peakAt = 0
    for (let i = 0; i < total; i++) if (Math.abs(out[i]) > Math.abs(out[peakAt])) peakAt = i
    expect(peakAt - impulseAt).toBe(LOW_PATH_DELAY)
  })

  // Главное, ради чего всё это: тон 12 кГц модель не видит вовсе, и без второго пути он
  // пропадал бы целиком — отсюда «голос как в телефонной трубке».
  it('проносит 12 кГц, которые низкий путь теряет целиком', () => {
    const source = tone(BLOCK_48K * 60, 12000, 48000)
    const from = LOW_PATH_DELAY + 4000
    const to = source.length - BLOCK_48K
    const reference = rms(source, from, to)
    expect(rms(lowPath(source), from, to) / reference).toBeLessThan(0.05)
    expect(rms(bothBands(source, 1), from, to) / reference).toBeGreaterThan(0.9)
  })

  it('приглушает верх заданным усилением, не трогая низ', () => {
    const highTone = tone(BLOCK_48K * 60, 12000, 48000)
    const lowTone = tone(BLOCK_48K * 60, 500, 48000)
    const from = LOW_PATH_DELAY + 4000
    const to = highTone.length - BLOCK_48K
    expect(rms(bothBands(highTone, 0), from, to) / rms(highTone, from, to)).toBeLessThan(0.05)
    expect(rms(bothBands(lowTone, 0), from, to) / rms(lowTone, from, to)).toBeGreaterThan(0.9)
  })

  // Стык полос — место, где обычно и заводится звон или провал: низ уже закрылся, верх
  // ещё не открылся. Проверяем частоты вокруг 7,5 кГц по обе стороны от среза.
  it('не даёт провала на стыке полос', () => {
    for (const hz of [6000, 7200, 7500, 8000, 9000]) {
      const source = tone(BLOCK_48K * 60, hz, 48000)
      const from = LOW_PATH_DELAY + 4000
      const to = source.length - BLOCK_48K
      const ratio = rms(bothBands(source, 1), from, to) / rms(source, from, to)
      expect(ratio, `${hz} Гц`).toBeGreaterThan(0.85)
      expect(ratio, `${hz} Гц`).toBeLessThan(1.15)
    }
  })

  // Усиление от модели считается по кадру 32 мс и обновляется раз в 16 мс — щелчок мыши
  // короче и успевает пройти целиком. Поэтому у верхней полосы свой детектор фронта;
  // без него возврат полосы вернул бы вместе с яркостью голоса и верхушки щелчков.
  it('давит короткий щелчок в верхах', () => {
    const source = new Float32Array(BLOCK_48K * 60)
    const clickAt = BLOCK_48K * 30
    const clickLength = 96 // 2 мс
    for (let i = 0; i < clickLength; i++) {
      source[clickAt + i] = 0.5 * Math.sin((2 * Math.PI * 12000 * i) / 48000)
    }
    // Щелчок на выходе ищем там, куда его сдвинул конвейер.
    const from = clickAt + LOW_PATH_DELAY - 96
    const to = from + clickLength + 192
    const peak = (signal: Float32Array) => {
      let max = 0
      for (let i = from; i < to; i++) max = Math.max(max, Math.abs(signal[i]))
      return max
    }
    // Сравниваем с тем же щелчком БЕЗ верхней полосы: остаток низкого пути здесь давить
    // некому (модели в тесте нет), и мерить надо ровно вклад верха. Без детектора он
    // проходит целиком — замер даёт полную амплитуду 0,5 против 0,08 у одного низа.
    expect(peak(bothBands(source, 1))).toBeLessThan(peak(bothBands(source, 0)) * 1.5)
  })

  // Обратная сторона того же детектора: шипящие живут ровно в этой полосе, и спутать их
  // со щелчком — значит съесть «с» и «ш». Отличает их скорость нарастания, поэтому тот же
  // тон, разогнанный за 30 мс, обязан пройти целиком.
  it('не трогает шипящую, разогнанную за 30 мс', () => {
    const source = new Float32Array(BLOCK_48K * 60)
    const startAt = BLOCK_48K * 20
    const rise = 1440 // 30 мс
    for (let i = 0; startAt + i < source.length; i++) {
      const envelope = Math.min(1, i / rise)
      source[startAt + i] = 0.5 * envelope * Math.sin((2 * Math.PI * 12000 * i) / 48000)
    }
    const from = startAt + LOW_PATH_DELAY + rise + 2000
    const to = source.length - BLOCK_48K
    const out = bothBands(source, 1)
    expect(rms(out, from, to) / rms(source, from, to)).toBeGreaterThan(0.9)
  })

  it('не возвращает изученное белое шипение при открытии модели на речи', () => {
    const high = new HighBandPath()
    const blocks = 150
    const source = tone(BLOCK_48K * blocks, 12000, 48000, 0.06)
    const out = new Float32Array(source.length)
    for (let block = 0; block < blocks; block++) {
      const offset = block * BLOCK_48K
      const chunk = new Float32Array(BLOCK_48K)
      const learning = block < 80
      high.mixInto(
        source.subarray(offset, offset + BLOCK_48K),
        learning ? 0.2 : 1,
        chunk,
        learning ? 0.2 : 0.9,
      )
      out.set(chunk, offset)
    }
    const from = BLOCK_48K * 110
    expect(rms(out, from) / rms(source, from)).toBeLessThan(0.22)
  })

  it('открывает сильный полезный верх поверх изученного шипения', () => {
    const high = new HighBandPath()
    const blocks = 140
    const source = new Float32Array(BLOCK_48K * blocks)
    const out = new Float32Array(source.length)
    for (let i = 0; i < source.length; i++) {
      const block = Math.floor(i / BLOCK_48K)
      const amplitude = block < 80 ? 0.03 : 0.35
      source[i] = amplitude * Math.sin((2 * Math.PI * 12000 * i) / 48000)
    }
    for (let block = 0; block < blocks; block++) {
      const offset = block * BLOCK_48K
      const chunk = new Float32Array(BLOCK_48K)
      const learning = block < 80
      high.mixInto(
        source.subarray(offset, offset + BLOCK_48K),
        learning ? 0.2 : 1,
        chunk,
        learning ? 0.2 : 0.9,
      )
      out.set(chunk, offset)
    }
    const from = BLOCK_48K * 105
    expect(rms(out, from) / rms(source, from)).toBeGreaterThan(0.85)
  })

  // Усиление между блоками обязано меняться плавно: скачок в 16 мс слышен щелчком, а
  // ловит его перепад между соседними отсчётами на границе блоков.
  it('меняет усиление без скачка на границе блока', () => {
    const source = tone(BLOCK_48K * 8, 12000, 48000)
    const high = new HighBandPath()
    const out = new Float32Array(source.length)
    for (let offset = 0, n = 0; offset + BLOCK_48K <= source.length; offset += BLOCK_48K, n++) {
      const chunk = new Float32Array(BLOCK_48K)
      high.mixInto(source.subarray(offset, offset + BLOCK_48K), n % 2 === 0 ? 1 : 0, chunk)
      out.set(chunk, offset)
    }
    // Тон 12 кГц сам по себе шагает не больше чем на амплитуду за отсчёт; всё, что
    // заметно выше, — это ступенька усиления.
    let maxStep = 0
    for (let i = LOW_PATH_DELAY + 100; i < out.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]))
    }
    expect(maxStep).toBeLessThan(0.55)
  })
})

// Буфер дрожания — это чистая задержка, и держать её больше необходимого нельзя: она
// прибавляется к разговору целиком. Раньше здесь стояли жёсткие три блока (48 мс) для
// всех; теперь он начинает с одного и растёт только там, где рвётся.
describe('буфер дрожания', () => {
  const block = (fill: number) => new Float32Array(BLOCK_48K).fill(fill)

  it('на ровной подаче отдаёт звук после первого же блока', () => {
    const buffer = new JitterBuffer()
    const out = new Float32Array(128)
    expect(buffer.targetBlocks).toBe(1)
    buffer.push(block(0.5))
    expect(buffer.read(out)).toBe(true)
    expect(out[0]).toBe(0.5)
  })

  it('до первого блока молчит, а не отдаёт мусор', () => {
    const buffer = new JitterBuffer()
    const out = new Float32Array(128).fill(9)
    expect(buffer.read(out)).toBe(false)
    expect(out.every((v) => v === 0)).toBe(true)
  })

  it('подрастает на каждом опустошении и упирается в потолок', () => {
    const buffer = new JitterBuffer(1, 4)
    const out = new Float32Array(BLOCK_48K)
    for (let attempt = 0; attempt < 10; attempt++) {
      // Кладём ровно один блок и вычитываем два — второй раз буфер пуст.
      buffer.push(block(0.5))
      buffer.read(out)
      buffer.read(out)
    }
    expect(buffer.targetBlocks).toBe(4)
  })

  it('накопив больше, перестаёт рваться на той же подаче', () => {
    // Подача рывками: два блока разом, потом пропуск. При запасе в два блока такой
    // рисунок обязан проигрываться без единого разрыва.
    const buffer = new JitterBuffer(2, 4)
    const out = new Float32Array(BLOCK_48K)
    buffer.push(block(0.1))
    buffer.push(block(0.2))
    let breaks = 0
    for (let round = 0; round < 20; round++) {
      if (round % 2 === 0) {
        buffer.push(block(0.3))
        buffer.push(block(0.4))
      }
      if (!buffer.read(out)) breaks++
    }
    expect(breaks).toBe(0)
  })

  it('не копит гору, если основной поток встал и отдал всё разом', () => {
    const buffer = new JitterBuffer(1, 4, 6)
    for (let i = 0; i < 50; i++) buffer.push(block(i / 50))
    const out = new Float32Array(BLOCK_48K)
    // Всё лишнее выброшено: на выходе должны оказаться последние блоки, а не первые.
    buffer.read(out)
    expect(out[0]).toBeGreaterThan(0.8)
  })

  it('после reset снова начинает с минимума', () => {
    const buffer = new JitterBuffer(1, 4)
    const out = new Float32Array(BLOCK_48K)
    buffer.push(block(0.5))
    buffer.read(out)
    buffer.read(out)
    expect(buffer.targetBlocks).toBe(2)
    buffer.reset()
    expect(buffer.targetBlocks).toBe(1)
    expect(buffer.read(out)).toBe(false)
  })

  it('в паузе постепенно отдаёт накопленную на старте задержку', () => {
    const buffer = new JitterBuffer(1, 4)
    const out = new Float32Array(BLOCK_48K)
    // Разовый джиттер (прогрев onnx) загнал буфер в потолок.
    for (let a = 0; a < 10; a++) { buffer.push(block(0.5)); buffer.read(out); buffer.read(out) }
    expect(buffer.targetBlocks).toBe(4)
    // Дальше машина спокойна и человек молчит: ровная подача ТИШИНЫ с запасом в очереди.
    for (let i = 0; i < 6; i++) buffer.push(block(0))
    let breaks = 0
    for (let r = 0; r < 2000; r++) {
      buffer.push(block(0))
      if (!buffer.read(out)) breaks++
    }
    // Ни одного разрыва — спуск идёт по стыкам тишина→тишина. И задержка вернулась к минимуму.
    expect(breaks).toBe(0)
    expect(buffer.targetBlocks).toBe(1)
  })

  it('на непрерывной речи задержку не трогает — щелчка не будет', () => {
    const buffer = new JitterBuffer(1, 4)
    const out = new Float32Array(BLOCK_48K)
    for (let a = 0; a < 10; a++) { buffer.push(block(0.5)); buffer.read(out); buffer.read(out) }
    expect(buffer.targetBlocks).toBe(4)
    // Та же ровная подача, но сигнал громкий: ронять блок нельзя, target обязан устоять.
    for (let i = 0; i < 6; i++) buffer.push(block(0.5))
    for (let r = 0; r < 2000; r++) { buffer.push(block(0.5)); buffer.read(out) }
    expect(buffer.targetBlocks).toBe(4)
  })
})
