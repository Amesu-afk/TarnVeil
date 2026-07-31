import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import { BINS, FRAME, highBandGain, HOP, StftFramer } from './gtcrnDsp'

// Ассеты и эталон лежат вне git (см. scripts/fetch-gtcrn-assets.mjs). Там, где их не
// качали — на чистой машине или в CI, — тест пропускается, а не падает.
const MODEL = join(process.cwd(), 'gtcrn-assets', 'gtcrn_simple.onnx')
const TESTDATA = join(process.cwd(), 'gtcrn-testdata')
const READY = existsSync(MODEL) && existsSync(join(TESTDATA, 'mix.wav'))

// Минимальный разбор 16-битного WAV: нужен только для сверки с эталоном.
function readWav(path: string): Float32Array {
  const buffer = readFileSync(path)
  let offset = 12
  while (offset < buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'data') {
      const samples = new Float32Array(size / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = buffer.readInt16LE(offset + 8 + i * 2) / 32768
      return samples
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error('нет чанка data')
}

const rms = (d: Float32Array, a = 0, b = d.length) => {
  let sum = 0
  for (let i = a; i < b; i++) sum += d[i] * d[i]
  return Math.sqrt(sum / (b - a))
}

// Смысл теста: модель — чужая, а вокруг неё наш код (STFT, корневое окно Ханна, порядок
// бинов, склейка с перекрытием). Ошибись в любом соглашении — и на выходе будет каша,
// которую на слух легко списать на «плохую модель». Поэтому гоняем официальный
// зашумлённый файл и сверяем с выходом эталонной реализации авторов.
describe('сверка с эталоном авторов GTCRN', () => {
  it.skipIf(!READY)('наш конвейер даёт то же, что официальная реализация', async () => {
    ort.env.wasm.wasmPaths = pathToFileURL(
      join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/',
    ).href
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    const session = await ort.InferenceSession.create(readFileSync(MODEL))

    const mix = readWav(join(TESTDATA, 'mix.wav'))
    const reference = readWav(join(TESTDATA, 'enh.wav'))

    const framer = new StftFramer()
    const spectrum = new Float32Array(BINS * 2)
    const block = new Float32Array(HOP)
    const enhanced = new Float32Array(mix.length)
    // Заодно собираем усиление верхней полосы по кадрам: им управляется всё, что выше
    // 8 кГц, а сама модель туда не смотрит (см. highBandGain).
    const gains: { gain: number; level: number }[] = []
    // Тип шире, чем Float32Array<ArrayBuffer>: массивы возвращаются из тензоров
    // onnxruntime, а те допускают и разделяемый буфер.
    let conv: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 16 * 16 * 33)
    let tra: Float32Array<ArrayBufferLike> = new Float32Array(2 * 3 * 1 * 1 * 16)
    let inter: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 33 * 16)

    for (let offset = 0; offset + HOP <= mix.length; offset += HOP) {
      framer.analyze(mix.subarray(offset, offset + HOP), spectrum)
      const out = await session.run({
        mix: new ort.Tensor('float32', spectrum, [1, BINS, 1, 2]),
        conv_cache: new ort.Tensor('float32', conv, [2, 1, 16, 16, 33]),
        tra_cache: new ort.Tensor('float32', tra, [2, 3, 1, 1, 16]),
        inter_cache: new ort.Tensor('float32', inter, [2, 1, 33, 16]),
      })
      conv = out.conv_cache_out.data as Float32Array
      tra = out.tra_cache_out.data as Float32Array
      inter = out.inter_cache_out.data as Float32Array
      const enh = out.enh.data as Float32Array
      gains.push({ gain: highBandGain(spectrum, enh), level: rms(mix, offset, offset + HOP) })
      framer.synthesize(enh, block)
      enhanced.set(block, offset)
    }

    // Наш выход отстаёт на кадр (STFT копит окно), эталон — нет. Ищем сдвиг по
    // максимуму взаимной корреляции, чтобы сравнивать одно и то же место.
    let bestShift = 0
    let bestScore = -Infinity
    const probeFrom = 16000
    const probeTo = 48000
    for (let shift = 0; shift <= FRAME; shift++) {
      let dot = 0
      for (let i = probeFrom; i < probeTo; i++) dot += enhanced[i + shift] * reference[i]
      if (dot > bestScore) {
        bestScore = dot
        bestShift = shift
      }
    }
    console.log('сдвиг относительно эталона:', bestShift, 'отсчётов')

    const from = 8000
    const to = mix.length - FRAME * 2
    let dot = 0
    let ourEnergy = 0
    let refEnergy = 0
    let errorEnergy = 0
    for (let i = from; i < to; i++) {
      const ours = enhanced[i + bestShift]
      const ref = reference[i]
      dot += ours * ref
      ourEnergy += ours * ours
      refEnergy += ref * ref
      errorEnergy += (ours - ref) * (ours - ref)
    }
    const correlation = dot / Math.sqrt(ourEnergy * refEnergy)
    const snr = 10 * Math.log10(refEnergy / errorEnergy)
    console.log('корреляция с эталоном:', correlation.toFixed(4))
    console.log('SNR относительно эталона:', snr.toFixed(1), 'дБ')
    console.log('шум до/после:', rms(mix).toFixed(4), '→', rms(enhanced).toFixed(4))

    // Замер: корреляция 1.0000 при SNR 48 дБ, то есть совпадение с точностью до
    // накопленной ошибки округления. Порог ниже — запас на другую версию рантайма.
    expect(correlation).toBeGreaterThan(0.99)
    // Сдвиг обязан быть ровно на шаг STFT: любой другой означает, что окно потеряло
    // выравнивание и звук поедет относительно видео и собеседника.
    expect(bestShift).toBe(HOP)

    // Верхняя полоса живёт этим усилением, и осмысленность его видна только на живой
    // речи: на громких кадрах оно обязано быть заметно выше, чем на тихих, иначе верх
    // либо шипит в паузах, либо глушит шипящие вместе с шумом.
    const sorted = [...gains].sort((a, b) => a.level - b.level)
    const quiet = sorted.slice(0, Math.round(sorted.length * 0.25))
    const loud = sorted.slice(Math.round(sorted.length * 0.75))
    const mean = (xs: { gain: number }[]) => xs.reduce((sum, x) => sum + x.gain, 0) / xs.length
    console.log('усиление верха: тихие кадры', mean(quiet).toFixed(3), 'громкие', mean(loud).toFixed(3))
    expect(mean(loud)).toBeGreaterThan(mean(quiet) * 1.5)
  }, 300_000)
})
