// Прогон ClickSuppressorV2 по файлу — тем же кодом, что стоит в боевом графе.
//
// «Умное» держит подавитель ударов всегда и ставит его ДО модели
// (см. audioTuning.ts: effectiveClickSuppression, clickSuppressorRunsBeforeDenoiser).
// Рендер демонстрации для сайта гонял только модель и поэтому показывал результат
// хуже, чем даёт приложение. Здесь недостающая ступень — и это тот самый файл
// clickSuppressionV2.ts, а не его переписанная копия: копия разошлась бы с боевой
// молча, ровно как разошёлся офлайновый тракт до этого.
//
//   node scripts/click-suppressor-offline.mjs вход.wav выход.wav \
//     [--events позиции.json] [--event-kind keyboard|pointer]
//
// --events принимает массив позиций (в отсчётах) доверенных событий ввода. Вид
// выбирается через --event-kind; по умолчанию это keyboard для совместимости со
// старыми прогонами. Без файла работает только акустический детектор.

import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readWav, writeWav } from './wav.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = resolve(HERE, '..', 'src', 'lib', 'audio', 'clickSuppressionV2.ts')
const QUANTUM = 128   // размер кванта AudioWorklet: от него зависит, в какой блок попадёт подсказка

function parseArgs(argv) {
  const positional = []
  const options = {
    events: null,
    eventKind: 'keyboard',
    hintLeadMs: 0,
    mode: 'full',
    overrides: new Map(),
  }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--events') options.events = argv[++i]
    else if (argv[i] === '--event-kind') options.eventKind = argv[++i]
    else if (argv[i] === '--mode') options.mode = argv[++i]
    else if (argv[i] === '--override') options.overrides = new Map(
      argv[++i].split(',').map((pair) => pair.split('=')))
    else if (argv[i] === '--hint-lead-ms') options.hintLeadMs = Number(argv[++i])
    else positional.push(argv[i])
  }
  if (positional.length !== 2) {
    throw new Error('нужны вход.wav и выход.wav')
  }
  if (!['full', 'quiet-only'].includes(options.mode)) {
    throw new Error('--mode: ожидается full или quiet-only')
  }
  if (!['keyboard', 'pointer'].includes(options.eventKind)) {
    throw new Error('--event-kind: ожидается keyboard или pointer')
  }
  return { input: positional[0], output: positional[1], ...options }
}

async function loadSuppressor(overrides) {
  // Node 24 снимает типы сам, поэтому грузится ИСХОДНЫЙ файл, а не его копия и не
  // сборка. Копия — как раз то, чем офлайновый тракт однажды уже разошёлся с боевым
  // на 12 дБ, и заметить это стоило нескольких дней.
  if (!overrides || overrides.size === 0) {
    const module = await import(pathToFileURL(SOURCE).href)
    return module.ClickSuppressorV2
  }
  // Для перебора порогов — и только для него — рядом кладётся копия с подменёнными
  // константами. Подменяется ровно объявление `const ИМЯ = ЧИСЛО`, иначе правка
  // разъехалась бы с логикой. Без --override копия не создаётся вовсе, поэтому
  // обычный прогон по-прежнему идёт по исходнику.
  let code = await readFile(SOURCE, 'utf8')
  for (const [name, value] of overrides) {
    const pattern = new RegExp(`^const ${name} = [-\\d.]+$`, 'm')
    if (!pattern.test(code)) throw new Error(`нет константы ${name}`)
    code = code.replace(pattern, `const ${name} = ${value}`)
  }
  const twin = resolve(HERE, '..', 'src', 'lib', 'audio', `.sweep-${process.pid}.ts`)
  await writeFile(twin, code, 'utf8')
  try {
    const module = await import(pathToFileURL(twin).href)
    return module.ClickSuppressorV2
  } finally {
    await rm(twin, { force: true })
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const { samples, sampleRate } = readWav(await readFile(args.input))
  const ClickSuppressorV2 = await loadSuppressor(args.overrides)

  let events = []
  if (args.events) {
    const lead = Math.round((args.hintLeadMs / 1000) * sampleRate)
    events = JSON.parse(await readFile(args.events, 'utf8')).map((at) => Math.max(0, at - lead))
    events.sort((a, b) => a - b)
  }

  const suppressor = new ClickSuppressorV2(sampleRate, { mode: args.mode })
  const output = new Float32Array(samples.length)
  const inBlock = new Float32Array(QUANTUM)
  const outBlock = new Float32Array(QUANTUM)
  let next = 0
  for (let start = 0; start < samples.length; start += QUANTUM) {
    const size = Math.min(QUANTUM, samples.length - start)
    // Сообщение с главного потока приходит МЕЖДУ квантами, а не внутри кванта:
    // подсказки, попавшие в этот блок, взводятся до его обработки.
    while (next < events.length && events[next] < start + size) {
      suppressor.hintInputNoise(args.eventKind)
      next++
    }
    inBlock.fill(0)
    inBlock.set(samples.subarray(start, start + size))
    suppressor.process(inBlock, outBlock)
    output.set(outBlock.subarray(0, size), start)
  }

  await writeFile(args.output, writeWav(output, sampleRate))
  process.stdout.write(JSON.stringify({
    отсчётов: samples.length,
    частота: sampleRate,
    подсказок: events.length,
    срабатываний: suppressor.detections,
    пропущено_под_речью: suppressor.skippedDuringSpeech,
    режим: args.mode,
    тип_события: args.eventKind,
    задержка_просмотра_вперёд_отсчётов: Math.round((8 / 1000) * sampleRate),
  }, null, 1) + '\n')
}

await main()
