// Готовит ассеты Умного шумодава и кладёт их туда, откуда их раздаёт приложение.
// В git они не лежат (~13 МБ, а клиент собирается на сервере из git archive — возили бы
// этот вес при каждом деплое), поэтому их забирают этим скриптом.
//
//   локально:  npm --prefix client run gtcrn:assets
//   на сервер: разово, см. подсказку в конце вывода
//
// Источники:
//   • потоковые TarnVeil GTCRN и near-field refiner — из явно заданных локальных
//     TARNVEIL_GTCRN_MODEL / TARNVEIL_NEARFIELD_MODEL. Уже установленные production-
//     модели не перезаписываем; официальный GTCRN (MIT) используем лишь как fallback.
//   • официальный RNNoise (BSD-3-Clause), собранный в Emscripten, — из
//     TARNVEIL_RNNOISE_MODULE / TARNVEIL_RNNOISE_WASM.
//   • рантайм onnxruntime-web — из локального node_modules, то есть ровно той версии,
//     с которой собран клиент. Скачивать его со стороны нельзя: разъехавшиеся версии
//     рантайма и загрузчика дают невнятные ошибки уже у пользователя.

import { mkdir, writeFile, stat, readFile } from 'node:fs/promises'
import { brotliCompress, constants } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const compress = promisify(brotliCompress)

const MODEL_URL = 'https://raw.githubusercontent.com/Xiaobin-Rong/gtcrn/main/stream/onnx_models/gtcrn_simple.onnx'
const SMART_MODEL_SOURCE = process.env.TARNVEIL_GTCRN_MODEL
const NEARFIELD_MODEL_SOURCE = process.env.TARNVEIL_NEARFIELD_MODEL
const RNNOISE_MODULE_SOURCE = process.env.TARNVEIL_RNNOISE_MODULE
const RNNOISE_WASM_SOURCE = process.env.TARNVEIL_RNNOISE_WASM
// Нужен именно не-jsep рантайм: jsep тянет WebGPU и весит вдвое больше, а мы считаем
// на wasm в одном потоке.
const ORT_FILES = ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
// НЕ public/: оттуда Vite унёс бы эти мегабайты в dist, а установщики десктопа — внутрь
// себя. dev-серверу этот путь подставляет плагин gtcrnDevAssets из vite.config.ts.
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, 'gtcrn-assets')

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} МБ`

async function alreadyThere(file, expected) {
  try {
    return (await stat(file)).size === expected
  } catch {
    return false
  }
}

async function put(relative, bytes, brotli) {
  const dest = join(target, relative)
  await mkdir(dirname(dest), { recursive: true })
  if (await alreadyThere(dest, bytes.length)) {
    console.log(`  = ${relative} (${mb(bytes.length)}, уже на месте)`)
  } else {
    await writeFile(dest, bytes)
    console.log(`  + ${relative} (${mb(bytes.length)})`)
  }
  if (brotli) {
    // Качество 9, а не 11: 11 жмёт эти мегабайты минутами ради процентов размера.
    const packed = await compress(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length },
    })
    await writeFile(`${dest}.br`, packed)
    console.log(`    ${relative}.br (${mb(packed.length)})`)
  }
}

console.log(`Ассеты GTCRN → ${target}`)

let smartModel
if (SMART_MODEL_SOURCE) {
  smartModel = await readFile(resolve(SMART_MODEL_SOURCE))
  console.log(`  TarnVeil GTCRN: ${resolve(SMART_MODEL_SOURCE)}`)
} else {
  try {
    smartModel = await readFile(join(target, 'gtcrn_simple.onnx'))
    console.log('  TarnVeil GTCRN: сохраняем уже установленную локальную модель')
  } catch {
    const response = await fetch(MODEL_URL)
    if (!response.ok) throw new Error(`gtcrn_simple.onnx: HTTP ${response.status}`)
    smartModel = Buffer.from(await response.arrayBuffer())
    console.log('  TarnVeil GTCRN: исходная DNS3-модель (fallback)')
  }
}
await put('gtcrn_simple.onnx', smartModel, true)

if (NEARFIELD_MODEL_SOURCE) {
  const nearfield = await readFile(resolve(NEARFIELD_MODEL_SOURCE))
  console.log(`  Near-field refiner: ${resolve(NEARFIELD_MODEL_SOURCE)}`)
  await put('nearfield_refiner.onnx', nearfield, true)
} else {
  try {
    const nearfield = await readFile(join(target, 'nearfield_refiner.onnx'))
    console.log('  Near-field refiner: сохраняем уже установленную локальную модель')
    await put('nearfield_refiner.onnx', nearfield, true)
  } catch {
    console.warn('  ! nearfield_refiner.onnx отсутствует: Умный запустится на одном GTCRN')
    console.warn('    Укажи TARNVEIL_NEARFIELD_MODEL при подготовке production-ассетов')
  }
}

if (Boolean(RNNOISE_MODULE_SOURCE) !== Boolean(RNNOISE_WASM_SOURCE)) {
  throw new Error('TARNVEIL_RNNOISE_MODULE и TARNVEIL_RNNOISE_WASM должны быть заданы вместе')
}
if (RNNOISE_MODULE_SOURCE && RNNOISE_WASM_SOURCE) {
  console.log(`  RNNoise module: ${resolve(RNNOISE_MODULE_SOURCE)}`)
  console.log(`  RNNoise wasm: ${resolve(RNNOISE_WASM_SOURCE)}`)
  await put('rnnoise.mjs', await readFile(resolve(RNNOISE_MODULE_SOURCE)), false)
  await put('rnnoise.wasm', await readFile(resolve(RNNOISE_WASM_SOURCE)), true)
} else {
  try {
    const rnnoiseModule = await readFile(join(target, 'rnnoise.mjs'))
    const rnnoiseWasm = await readFile(join(target, 'rnnoise.wasm'))
    console.log('  RNNoise: сохраняем уже установленную локальную сборку')
    await put('rnnoise.mjs', rnnoiseModule, false)
    await put('rnnoise.wasm', rnnoiseWasm, true)
  } catch {
    console.warn('  ! RNNoise отсутствует: Умный откатится на обычное шумоподавление')
    console.warn('    Укажи TARNVEIL_RNNOISE_MODULE и TARNVEIL_RNNOISE_WASM')
  }
}

const ortDist = join(root, 'node_modules', 'onnxruntime-web', 'dist')
for (const name of ORT_FILES) {
  const bytes = await readFile(join(ortDist, name))
  await put(join('ort', name), bytes, name.endsWith('.wasm'))
}

// Эталонные записи авторов для теста сверки (src/lib/gtcrnReference.test.ts). Кладём
// ОТДЕЛЬНО от раздаваемых ассетов: сервер отдаёт всю папку gtcrn/ наружу, а тестовым
// файлам там делать нечего.
const testData = process.argv[2] ? null : join(root, 'gtcrn-testdata')
if (testData) {
  await mkdir(testData, { recursive: true })
  console.log('Эталон для теста сверки:')
  const referenceModel = await fetch(MODEL_URL)
  if (!referenceModel.ok) throw new Error(`reference gtcrn: HTTP ${referenceModel.status}`)
  const referenceModelBytes = Buffer.from(await referenceModel.arrayBuffer())
  await writeFile(join(testData, 'gtcrn_reference.onnx'), referenceModelBytes)
  console.log(`  + gtcrn_reference.onnx (${mb(referenceModelBytes.length)})`)
  for (const name of ['mix.wav', 'enh.wav']) {
    const wav = await fetch(`https://raw.githubusercontent.com/Xiaobin-Rong/gtcrn/main/stream/test_wavs/${name}`)
    if (!wav.ok) throw new Error(`${name}: HTTP ${wav.status}`)
    const bytes = Buffer.from(await wav.arrayBuffer())
    const dest = join(testData, name)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, bytes)
    console.log(`  + ${name} (${mb(bytes.length)})`)
  }
}

console.log('')
console.log('На сервере разово:')
console.log('  cd /opt/voxgrid/client && npm run gtcrn:assets -- /opt/voxgrid/server/gtcrn')
console.log('  Для полного Умного задай модели GTCRN/near-field и оба TARNVEIL_RNNOISE_*')
