// Готовит рантайм onnxruntime-web, который приложение раздаёт под /gtcrn/ort/.
//
// Модели шумодава лежат отдельно: SmartNet — в smartnet-assets, а удалённый каскад
// GTCRN больше не нужен. Историческое имя папки и префикса оставлено ради совместимости
// путей в smartnet.ts, marketing/processAudioFile.ts и server/src/app.ts.
//
// Рантайм в git не кладём (~13 МБ, а сервер собирается из git archive), поэтому берём
// его из локального node_modules — ровно той версии, с которой собран клиент. Скачивать
// со стороны нельзя: разъехавшиеся версии рантайма и загрузчика дают невнятные ошибки
// уже у пользователя.
//
//   локально:  npm --prefix client run gtcrn:assets

import { mkdir, writeFile, stat, readFile } from 'node:fs/promises'
import { brotliCompress, constants } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const compress = promisify(brotliCompress)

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

console.log(`Рантайм onnxruntime → ${target}`)
const ortDist = join(root, 'node_modules', 'onnxruntime-web', 'dist')
for (const name of ORT_FILES) {
  const bytes = await readFile(join(ortDist, name))
  await put(join('ort', name), bytes, name.endsWith('.wasm'))
}

console.log('')
console.log('На сервере разово:')
console.log('  cd /opt/voxgrid/client && npm run gtcrn:assets -- /opt/voxgrid/server/gtcrn')
