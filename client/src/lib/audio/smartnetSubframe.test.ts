import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import {
  SMARTNET_BINS,
  SMARTNET_FINE_BINS,
  SMARTNET_FINE_HOP,
  SMARTNET_FRAME,
  SMARTNET_HOP,
  SMARTNET_SUBFRAMES,
  SmartNetMultiresStft,
} from './smartnetDsp'
import {
  MASK_LOOKAHEAD_DELAY_SAMPLES,
  SmartNetMaskLookahead,
} from './smartnetMaskLookahead'
import fixture from './__fixtures__/smartnet-subframe-chain.json'

const MODEL = join(process.cwd(), 'smartnet-assets', `${fixture.model}.onnx`)
const READY = existsSync(MODEL)

// Тот же сигнал, что генерировал эталон. Формула повторяется, а не возится массивом.
function source(count: number): Float32Array {
  const value = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const tone = 0.22 * Math.sin(i * 0.031) + 0.11 * Math.sin(i * 0.211 + 0.7)
    const click = i >= 2400 && i < 2404 ? 0.55 : 0
    const noise = 0.02 * Math.sin(i * 1.7 + Math.cos(i * 0.37) * 3.1)
    value[i] = 0.35 * (tone + click + noise)
  }
  return value
}

function expectedOutput(): Float32Array {
  const bytes = Buffer.from(fixture.expected_base64, 'base64')
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
}

function decibels(value: number): number {
  return 20 * Math.log10(Math.max(value, 1e-12))
}

describe('SmartNet subframe chain', () => {
  // Сверка с эталоном, а не проверка «на конечность». Любая внутренне согласованная
  // ошибка сетки - не тот сдвиг короткого окна, не тот срез выхода - даёт гладкий
  // звук и проходит всё остальное. Именно так тут однажды уехало на 240 отсчётов.
  it.skipIf(!READY)('совпадает с эталонной цепочкой, сверенной с torch', async () => {
    ort.env.wasm.wasmPaths = pathToFileURL(
      join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/',
    ).href
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    const session = await ort.InferenceSession.create(readFileSync(MODEL))
    expect(session.inputNames).toContain('fine_spectrum')

    const meta = session.inputMetadata[session.inputNames.indexOf('hidden')]
    const shape = 'shape' in meta ? meta.shape : []
    const hiddenSize = shape[shape.length - 1] as number
    let hidden: Float32Array<ArrayBufferLike> = new Float32Array(hiddenSize)
    let previous: Float32Array<ArrayBufferLike> = new Float32Array(SMARTNET_BINS)

    const grid = new SmartNetMultiresStft()
    const spectrum = new Float32Array(SMARTNET_BINS * 2)
    const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
    const input = source(fixture.samples)
    const frames = Math.floor(input.length / SMARTNET_HOP)
    const produced = new Float32Array(frames * SMARTNET_HOP)
    const block = new Float32Array(SMARTNET_HOP)

    for (let frame = 0; frame < frames; frame++) {
      grid.analyze(
        input.subarray(frame * SMARTNET_HOP, (frame + 1) * SMARTNET_HOP), spectrum, fine)
      const outputs = await session.run({
        spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenSize]),
        previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
        fine_spectrum: new ort.Tensor(
          'float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
      })
      hidden = outputs.hidden_out.data as Float32Array<ArrayBufferLike>
      previous = outputs.log_magnitude_out.data as Float32Array<ArrayBufferLike>
      expect(outputs.enhanced.dims).toEqual([1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
      grid.synthesize(outputs.enhanced.data as Float32Array, block)
      produced.set(block, frame * SMARTNET_HOP)
    }

    // Эталон стоит на временной оси ВХОДА (офлайн срезает разгон), а воркер отдаёт
    // звук на своей - отсюда постоянный сдвиг. Он не подгоняется, а ищется и потом
    // сверяется с числом, которое обязано получиться из геометрии сеток: длинный
    // тракт отстаёт на 1024 - 480 = 544, а подкадровый синтезирует на короткой сетке
    // и успевает на fine_hop раньше. Уехавший грид сдвинет это число, и тест упадёт
    // не на пороге, а на самом сдвиге - там, где ошибку видно.
    const reference = expectedOutput()
    const expectedShift = SMARTNET_FRAME - SMARTNET_HOP - SMARTNET_FINE_HOP
    let bestShift = -1
    let bestGap = -Infinity
    let peak = 0
    for (let i = 0; i < reference.length; i++) peak = Math.max(peak, Math.abs(reference[i]))
    // Отсчёт за отсчётом: сетка с шагом промахнулась бы мимо истинного сдвига и
    // сообщила соседний, превратив точную проверку в приблизительную.
    for (let shift = 0; shift <= SMARTNET_FRAME; shift++) {
      const size = Math.min(produced.length - shift, reference.length)
      if (size < 4000) continue
      let worst = 0
      for (let i = 0; i < size; i++) {
        worst = Math.max(worst, Math.abs(produced[shift + i] - reference[i]))
      }
      const gap = decibels(peak) - decibels(worst)
      if (gap > bestGap) {
        bestGap = gap
        bestShift = shift
      }
    }
    expect(bestShift).toBe(expectedShift)
    // Порог с запасом на float32 и на другую реализацию БПФ.
    expect(bestGap).toBeGreaterThan(60)

    // И то, ради чего считался сдвиг: заимствование маски забирает ровно те 240
    // отсчётов, которые подкадровый синтез сэкономил, поэтому СКВОЗНАЯ задержка
    // остаётся прежней - 544 отсчёта, как у длинного тракта. Утверждение про
    // «плюс 5 мс к задержке» проверяется здесь, а не берётся из арифметики.
    grid.reset()
    const lookahead = new SmartNetMaskLookahead()
    const borrowed = new Float32Array(frames * SMARTNET_HOP)
    const shaped = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
    hidden = new Float32Array(hiddenSize)
    previous = new Float32Array(SMARTNET_BINS)
    for (let frame = 0; frame < frames; frame++) {
      grid.analyze(
        input.subarray(frame * SMARTNET_HOP, (frame + 1) * SMARTNET_HOP), spectrum, fine)
      const outputs = await session.run({
        spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenSize]),
        previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
        fine_spectrum: new ort.Tensor(
          'float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
      })
      hidden = outputs.hidden_out.data as Float32Array<ArrayBufferLike>
      previous = outputs.log_magnitude_out.data as Float32Array<ArrayBufferLike>
      lookahead.process(outputs.enhanced.data as Float32Array, fine, shaped)
      grid.synthesize(shaped, block)
      borrowed.set(block, frame * SMARTNET_HOP)
    }
    let borrowedShift = -1
    let borrowedGap = -Infinity
    for (let shift = 0; shift <= SMARTNET_FRAME; shift++) {
      const size = Math.min(borrowed.length - shift, reference.length)
      if (size < 4000) continue
      let worst = 0
      for (let i = 0; i < size; i++) {
        worst = Math.max(worst, Math.abs(borrowed[shift + i] - reference[i]))
      }
      const gap = decibels(peak) - decibels(worst)
      if (gap > borrowedGap) {
        borrowedGap = gap
        borrowedShift = shift
      }
    }
    expect(borrowedShift).toBe(expectedShift + MASK_LOOKAHEAD_DELAY_SAMPLES)
    expect(borrowedShift).toBe(SMARTNET_FRAME - SMARTNET_HOP)
    // Приём придавливает часть полос, поэтому совпадения в отсчёт тут нет и быть не
    // должно - проверяется, что это тот же звук, а не другой.
    expect(borrowedGap).toBeGreaterThan(15)
  }, 180_000)
})

describe('SmartNetMaskLookahead', () => {
  const stride = SMARTNET_FINE_BINS * 2
  const length = SMARTNET_SUBFRAMES * stride

  function frames(values: number[][]): Float32Array {
    const value = new Float32Array(length)
    values.forEach((pair, sub) => {
      for (let bin = 0; bin < SMARTNET_FINE_BINS; bin++) {
        value[sub * stride + bin * 2] = pair[0]
        value[sub * stride + bin * 2 + 1] = pair[1]
      }
    })
    return value
  }

  it('задерживает ровно на один короткий кадр', () => {
    expect(MASK_LOOKAHEAD_DELAY_SAMPLES).toBe(SMARTNET_FINE_HOP)
    const lookahead = new SmartNetMaskLookahead(1)
    const output = new Float32Array(length)
    // Вход и выход совпадают, значит усиление всюду единица и занимать нечего:
    // остаётся чистая задержка.
    const first = frames([[0.5, 0], [0.25, 0]])
    lookahead.process(first, first, output)
    expect(output[0]).toBeCloseTo(0, 6)
    expect(output[stride]).toBeCloseTo(0.5, 6)
    const second = frames([[0.125, 0], [0.0625, 0]])
    lookahead.process(second, second, output)
    expect(output[0]).toBeCloseTo(0.25, 6)
    expect(output[stride]).toBeCloseTo(0.125, 6)
  })

  it('придавливает кадр, когда следующий придавлен глубже', () => {
    const input = frames([[1, 0], [1, 0]])
    const lookahead = new SmartNetMaskLookahead(1)
    const first = new Float32Array(length)
    // Усиления кадров 1 и 0.25. Заимствование происходит УЖЕ на этом вызове: кадр 0
    // уходит вторым в выход и по дороге занимает у кадра 1, становясь вчетверо тише.
    lookahead.process(frames([[1, 0], [0.25, 0]]), input, first)
    expect(first[0]).toBeCloseTo(0, 6)
    expect(first[stride]).toBeCloseTo(0.25, 6)
    const second = new Float32Array(length)
    lookahead.process(frames([[1, 0], [1, 0]]), input, second)
    // Придержанный кадр (сам 0.25) занимает у соседа с усилением 1 - не трогаем.
    expect(second[0]).toBeCloseTo(0.25, 6)
    expect(second[stride]).toBeCloseTo(1, 6)
  })

  it('никогда не усиливает', () => {
    const input = frames([[1, 0], [1, 0]])
    const lookahead = new SmartNetMaskLookahead(0.5)
    const first = new Float32Array(length)
    // Следующий кадр придавлен СЛАБЕЕ: отношение больше единицы и обязано срезаться,
    // иначе приём начал бы возвращать в звук то, что модель убрала.
    lookahead.process(frames([[0.25, 0], [1, 0]]), input, first)
    expect(first[stride]).toBeCloseTo(0.25, 6)
    const second = new Float32Array(length)
    lookahead.process(frames([[1, 0], [1, 0]]), input, second)
    expect(second[0]).toBeCloseTo(1, 6)
    expect(second[0]).toBeLessThanOrEqual(1 + 1e-6)
  })
})
