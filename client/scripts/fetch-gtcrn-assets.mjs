// Качает ассеты тестового шумодава GTCRN и кладёт их туда, откуда их раздаёт приложение.
// В git они не лежат (~13 МБ, а клиент собирается на сервере из git archive — возили бы
// этот вес при каждом деплое), поэтому их забирают этим скриптом.
//
//   локально:  npm --prefix client run gtcrn:assets
//   на сервер: разово, см. подсказку в конце вывода
//
// Два источника:
//   • модель gtcrn_simple.onnx (0,5 МБ) — из официального репозитория GTCRN, лицензия
//     MIT. Берём у первоисточника, а не из чужой сборки: провенанс важнее удобства.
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

const response = await fetch(MODEL_URL)
if (!response.ok) throw new Error(`gtcrn_simple.onnx: HTTP ${response.status}`)
await put('gtcrn_simple.onnx', Buffer.from(await response.arrayBuffer()), true)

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
  console.log('Эталон для теста сверки:')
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
