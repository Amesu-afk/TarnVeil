// Прогон шумодава по файлу — тем же кодом, что стоит в боевом воркере.
//
//   node scripts/smartnet-offline.mjs вход.wav выход.wav [--model smartnet-v54-psa]
//
// Зачем ещё один прогон, когда рендер демонстрации уже умел гонять ONNX сам:
// с v54 модель перестала быть «одним графом с одной сеткой кадров». Она смотрит
// на длинном окне, отвечает ДВУМЯ короткими кадрами, и поверх её выхода стоит
// заимствование маски у соседнего подкадра (smartnetMaskLookahead). Питоновский
// двойник этой сборки — ровно та ошибка, которая в этом проекте уже стоила
// нескольких дней: офлайновый тракт разошёлся с боевым на 12 дБ и молчал об этом.
// Поэтому здесь грузятся ИСХОДНЫЕ smartnetDsp.ts и smartnetMaskLookahead.ts, а
// ветка подкадровой сетки включается по наличию входа `fine_spectrum` в самом
// графе — ровно тем же условием, что в воркере.
//
// Отличий от воркера ровно два, и оба вынужденные: блоки берутся из файла, а не
// из MessagePort, и onnxruntime исполняется в Node. Порядок вызовов, состояние и
// его перенос между кадрами — те же.

import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import { readWav, writeWav } from './wav.mjs'

// Обычного снятия типов мало: в `gtcrnDsp.ts` есть параметр-свойство
// (`constructor(private readonly size: number)`), а его Node умеет только с
// преобразованием. Флаг задаётся при СТАРТЕ процесса, поэтому проще перезапустить
// себя с ним, чем требовать его от каждого, кто зовёт этот прогон.
if (process.features.typescript !== 'transform') {
  const again = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit' },
  )
  process.exit(again.status ?? 1)
}

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = resolve(HERE, '..')
const DSP = resolve(CLIENT, 'src', 'lib', 'audio', 'smartnetDsp.ts')
const LOOKAHEAD = resolve(CLIENT, 'src', 'lib', 'audio', 'smartnetMaskLookahead.ts')
const SMARTNET = resolve(CLIENT, 'src', 'lib', 'audio', 'smartnet.ts')
const ASSETS = resolve(CLIENT, 'smartnet-assets')

// Node снимает типы сам, но расширения ему нужны, а исходники клиента пишут импорты
// по-браузерному («./gtcrnDsp»). Дописываем `.ts` только там, где обычное разрешение
// уже не нашло файл: это позволяет грузить БОЕВЫЕ исходники вместо их копий, ради
// чего весь этот прогон и существует.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (!specifier.startsWith('.')) throw error
      return next(`${specifier}.ts`, context)
    }
  },
})

function parseArgs(argv) {
  const positional = []
  let model = null
  // По умолчанию повторяем Worker: он синтезирует выход модели напрямую.
  // Заимствование маски осталось отдельным экспериментом, добавляющим 5 мс.
  let maskLookahead = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i]
    else if (argv[i] === '--mask-lookahead') maskLookahead = true
    else if (argv[i] === '--no-mask-lookahead') maskLookahead = false
    else positional.push(argv[i])
  }
  if (positional.length !== 2) throw new Error('нужны вход.wav и выход.wav')
  return { input: positional[0], output: positional[1], model, maskLookahead }
}

// Имя модели по умолчанию берём у клиента, а не пишем здесь: смена чекпойнта
// правится в одном месте (smartnet.ts), и рендер обязан следовать за ней сам.
async function defaultModelName() {
  const source = await readFile(SMARTNET, 'utf8')
  const match = source.match(/^export const SMARTNET_MODEL = '([^']+)'$/m)
  if (!match) throw new Error('не нашёл SMARTNET_MODEL в smartnet.ts')
  return match[1]
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const modelName = args.model ?? (await defaultModelName())
  const modelPath = join(ASSETS, `${modelName}.onnx`)

  const dsp = await import(pathToFileURL(DSP).href)
  const { SmartNetMaskLookahead } = await import(pathToFileURL(LOOKAHEAD).href)
  const {
    SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_HOP, SMARTNET_RATE, SMARTNET_SUBFRAMES,
    SmartNetMultiresStft, SmartNetStft,
  } = dsp

  const { samples, sampleRate } = readWav(await readFile(args.input))
  if (sampleRate !== SMARTNET_RATE) {
    throw new Error(`тракт рассчитан на ${SMARTNET_RATE} Hz, а файл ${sampleRate}`)
  }

  ort.env.wasm.wasmPaths = pathToFileURL(join(CLIENT, 'node_modules', 'onnxruntime-web', 'dist') + '/').href
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  const session = await ort.InferenceSession.create(await readFile(modelPath), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })

  // Ширину состояния читаем у графа, как воркер: зашитое число не упало бы, а тихо
  // скормило бы сети обрезанное состояние и вернуло правдоподобный шум.
  const hiddenMeta = session.inputMetadata[session.inputNames.indexOf('hidden')]
  const hiddenShape = 'shape' in hiddenMeta ? hiddenMeta.shape : []
  const hiddenSize = hiddenShape[hiddenShape.length - 1]
  if (typeof hiddenSize !== 'number' || hiddenSize <= 0) throw new Error('граф не объявил ширину состояния')

  const multi = session.inputNames.includes('fine_spectrum')
  const framer = multi ? new SmartNetMultiresStft() : new SmartNetStft()
  const lookahead = multi && args.maskLookahead ? new SmartNetMaskLookahead() : null
  const fineLength = SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2
  const spectrum = new Float32Array(SMARTNET_BINS * 2)
  const fineSpectrum = new Float32Array(multi ? fineLength : 0)
  const fineOutput = new Float32Array(multi ? fineLength : 0)
  let hidden = new Float32Array(hiddenSize)
  let previous = new Float32Array(SMARTNET_BINS)

  const blocks = Math.floor(samples.length / SMARTNET_HOP)
  const out = new Float32Array(blocks * SMARTNET_HOP)
  const block = new Float32Array(SMARTNET_HOP)
  const produced = new Float32Array(SMARTNET_HOP)

  for (let step = 0; step < blocks; step++) {
    block.set(samples.subarray(step * SMARTNET_HOP, (step + 1) * SMARTNET_HOP))
    if (multi) framer.analyze(block, spectrum, fineSpectrum)
    else framer.analyze(block, spectrum)

    const feed = {
      spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
      hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenSize]),
      previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
    }
    if (multi) {
      feed.fine_spectrum = new ort.Tensor(
        'float32', fineSpectrum, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
    }
    const outputs = await session.run(feed)
    hidden = outputs.hidden_out.data
    previous = outputs.log_magnitude_out.data
    const enhanced = outputs.enhanced.data
    if (lookahead) {
      lookahead.process(enhanced, fineSpectrum, fineOutput)
      framer.synthesize(fineOutput, produced)
    } else if (multi) {
      framer.synthesize(enhanced, produced)
    } else {
      framer.synthesize(enhanced, produced)
    }
    out.set(produced, step * SMARTNET_HOP)
  }

  await writeFile(args.output, writeWav(out, sampleRate))
  process.stdout.write(JSON.stringify({
    модель: modelName,
    отсчётов: out.length,
    частота: sampleRate,
    сетка: multi ? 'подкадровая' : 'одна',
    взгляд_вперёд_маски: lookahead !== null,
    ширина_состояния: hiddenSize,
  }, null, 1) + '\n')
}

await main()
