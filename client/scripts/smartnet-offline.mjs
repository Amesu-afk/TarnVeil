// Файловый прогон нейросетевой стадии SmartNet с явным профилем.
//
// Текущая стадия обычного «Умного», включая quiet protection и хвост файла:
//   node scripts/smartnet-offline.mjs вход.wav выход.wav --profile production
// Исторический вывод модели (без guard, без выравнивания/flush):
//   node scripts/smartnet-offline.mjs вход.wav выход.wav --profile model-only
//
// Без --profile сохраняется старое поведение для воспроизведения архивных опытов,
// но stderr предупреждает, что это не нынешний профиль. production использует
// исходные DSP/guard клиента; модель и профиль по умолчанию читаются из smartnet.ts.
// Это не полный звонок: здесь нет capture AEC, уровня микрофона, post-leveler,
// комфортного шума, Worklet scheduling, Opus или сети.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import { readWav, writeWav } from './wav.mjs'
import { parseSmartNetOfflineArgs } from './smartnet-offline-options.mjs'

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
const PROTECTION = resolve(CLIENT, 'src', 'lib', 'audio', 'smartnetQuietProtection.ts')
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

// Имя модели по умолчанию берём у клиента, а не пишем здесь: смена чекпойнта
// правится в одном месте (smartnet.ts), и рендер обязан следовать за ней сам.
async function defaultModelName() {
  const source = await readFile(SMARTNET, 'utf8')
  const match = source.match(/^export const SMARTNET_MODEL = '([^']+)'$/m)
  if (!match) throw new Error('не нашёл SMARTNET_MODEL в smartnet.ts')
  return match[1]
}

async function main() {
  const args = parseSmartNetOfflineArgs(process.argv.slice(2))
  if (!args.profileExplicit) console.error('Исторический model-only: для нынешней нейростадии укажите --profile production; полный звонок этим скриптом не воспроизводится.')
  const shippedModel = await defaultModelName()
  const modelName = args.model ?? shippedModel
  const modelPath = join(ASSETS, `${modelName}.onnx`)
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  const inputBytes = await readFile(args.input), modelBytes = await readFile(modelPath)
  const policySource = await readFile(SMARTNET, 'utf8')
  let quietProfile = null
  if (args.profile === 'production') {
    const helper = policySource.split('export function smartNetOptionsForAudioProcessing')[1]?.split('export async function')[0]
    quietProfile = helper?.match(/quietProtection:\s*'([^']+)'/)?.[1]
    if (quietProfile !== 'protect12-v1' && quietProfile !== 'protect12-bounded-v1') throw new Error('не удалось прочитать текущий quiet-профиль клиента')
  }

  const dsp = await import(pathToFileURL(DSP).href)
  const { SmartNetMaskLookahead } = await import(pathToFileURL(LOOKAHEAD).href)
  const { SmartNetQuietProtection } = await import(pathToFileURL(PROTECTION).href)
  const {
    SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_HOP, SMARTNET_RATE, SMARTNET_SUBFRAMES,
    SmartNetMultiresStft, SmartNetStft,
  } = dsp

  const { samples, sampleRate } = readWav(inputBytes)
  if (!samples.every(Number.isFinite)) throw new Error('вход содержит нечисловые отсчёты')
  if (sampleRate !== SMARTNET_RATE) {
    throw new Error(`тракт рассчитан на ${SMARTNET_RATE} Hz, а файл ${sampleRate}`)
  }

  ort.env.wasm.wasmPaths = pathToFileURL(join(CLIENT, 'node_modules', 'onnxruntime-web', 'dist') + '/').href
  ort.env.wasm.numThreads = 1
  ort.env.logLevel = 'error'
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
  try {

  // Ширину состояния читаем у графа, как воркер: зашитое число не упало бы, а тихо
  // скормило бы сети обрезанное состояние и вернуло правдоподобный шум.
  const hiddenMeta = session.inputMetadata[session.inputNames.indexOf('hidden')]
  const hiddenShape = 'shape' in hiddenMeta ? hiddenMeta.shape : []
  const hiddenSize = hiddenShape[hiddenShape.length - 1]
  if (typeof hiddenSize !== 'number' || hiddenSize <= 0) throw new Error('граф не объявил ширину состояния')

  const multi = session.inputNames.includes('fine_spectrum')
  if (quietProfile && !multi) throw new Error('текущий quiet-профиль требует fine_spectrum')
  const framer = multi ? new SmartNetMultiresStft() : new SmartNetStft()
  const lookahead = multi && args.maskLookahead ? new SmartNetMaskLookahead() : null
  const protection = quietProfile ? new SmartNetQuietProtection(quietProfile) : null
  const synthesisDelay = (multi ? dsp.SMARTNET_SUBFRAME_DELAY : dsp.SMARTNET_FRAME - SMARTNET_HOP)
    + (lookahead ? dsp.SMARTNET_FINE_HOP : 0)
  const fineLength = SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2
  const spectrum = new Float32Array(SMARTNET_BINS * 2)
  const fineSpectrum = new Float32Array(multi ? fineLength : 0)
  const fineOutput = new Float32Array(multi ? fineLength : 0)
  let hidden = new Float32Array(hiddenSize)
  let previous = new Float32Array(SMARTNET_BINS)

  const aligned = args.profile === 'production'
  const blocks = aligned ? Math.ceil((samples.length + synthesisDelay) / SMARTNET_HOP) : Math.floor(samples.length / SMARTNET_HOP)
  const out = new Float32Array(blocks * SMARTNET_HOP)
  const block = new Float32Array(SMARTNET_HOP)
  const produced = new Float32Array(SMARTNET_HOP)
  const speechProbabilities = args.probabilities ? [] : null

  for (let step = 0; step < blocks; step++) {
    if (aligned) block.fill(0)
    const at = step * SMARTNET_HOP
    if (at < samples.length) block.set(samples.subarray(at, at + SMARTNET_HOP))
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
    if (speechProbabilities) {
      // Same head and transform the realtime worker uses for the pause gate.
      const logits = outputs.auxiliary_logits?.data
      speechProbabilities.push(logits instanceof Float32Array && Number.isFinite(logits[0])
        ? 1 / (1 + Math.exp(-logits[0]))
        : null)
    }
    protection?.apply(fineSpectrum, enhanced)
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

  const result = aligned ? out.subarray(synthesisDelay, synthesisDelay + samples.length) : out
  const outputBytes = writeWav(result, sampleRate)
  await writeFile(args.output, outputBytes)
  if (speechProbabilities) {
    // Aligned output sample i corresponds to source sample i, so the pause gate
    // can consume these hop probabilities with the same sequence mapping the
    // worklet uses. Null marks a model without auxiliary outputs.
    await writeFile(args.probabilities, JSON.stringify({
      model: modelName, hop: SMARTNET_HOP, rate: SMARTNET_RATE,
      inputSamples: samples.length, blocks, aligned, synthesisDelay,
      probabilities: speechProbabilities,
    }) + '\n')
  }
  process.stdout.write(JSON.stringify({
    модель: modelName,
    отсчётов: result.length,
    частота: sampleRate,
    сетка: multi ? 'подкадровая' : 'одна',
    взгляд_вперёд_маски: lookahead !== null,
    ширина_состояния: hiddenSize,
    profile: args.profile,
    quietProtection: quietProfile,
    inputSamples: samples.length,
    outputAligned: aligned,
    synthesisDelaySamples: synthesisDelay,
    tailFlushed: aligned,
    shippedModel: modelName === shippedModel,
    hashes: { model: digest(modelBytes), input: digest(inputBytes), output: digest(outputBytes), dsp: digest(await readFile(DSP)), guard: digest(await readFile(PROTECTION)), policy: digest(Buffer.from(policySource)) },
    scope: 'Neural stage only. No capture AEC, leveler, comfort noise, scheduling, codec or network.',
  }, null, 1) + '\n')
  } finally { await session.release() }
}

await main()
