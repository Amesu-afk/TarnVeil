// Качает ассеты нейросетевого шумодава DeepFilterNet 3 и кладёт их туда, откуда их
// раздаёт приложение. В git они не лежат (~24 МБ, а клиент собирается на сервере из
// git archive — возили бы этот вес при каждом деплое), поэтому их забирают этим скриптом.
//
//   локально:  npm --prefix client run dfn3:assets
//   на сервер: разово, см. подсказку в конце вывода
//
// Источник — CDN пакета deepfilternet3-noise-filter (лицензия MIT/Apache-2.0, как и у
// самой модели). Мы копируем файлы к себе намеренно: ходить на чужой CDN из каждого
// звонка нельзя ни по приватности, ни по надёжности.

import { mkdir, writeFile, stat } from 'node:fs/promises'
import { brotliCompress, constants } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const compress = promisify(brotliCompress)

const SOURCE = 'https://cdn.mezon.ai/AI/models/datas/noise_suppression/deepfilternet3'
const FILES = [
  // wasm сжимаем сами: чужой CDN отдаёт его без сжатия все 16 МБ, brotli делает ~3,2 МБ.
  { path: 'v3/pkg/df_bg.wasm', brotli: true },
  // модель уже .tar.gz — сжимать повторно нечего.
  { path: 'v3/models/DeepFilterNet3_onnx.tar.gz', brotli: false },
]

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
// НЕ public/: оттуда Vite унёс бы эти 24 МБ в dist, а установщики десктопа — внутрь себя.
// dev-серверу этот путь подставляет плагин dfn3DevAssets из vite.config.ts.
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dfn3-assets')

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} МБ`

async function alreadyThere(file, expected) {
  try {
    return (await stat(file)).size === expected
  } catch {
    return false
  }
}

console.log(`Ассеты DeepFilterNet 3 → ${target}`)
for (const { path, brotli } of FILES) {
  const dest = join(target, path)
  await mkdir(dirname(dest), { recursive: true })

  const response = await fetch(`${SOURCE}/${path}`)
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())

  if (await alreadyThere(dest, bytes.length)) {
    console.log(`  = ${path} (${mb(bytes.length)}, уже на месте)`)
  } else {
    await writeFile(dest, bytes)
    console.log(`  + ${path} (${mb(bytes.length)})`)
  }

  if (brotli) {
    // Качество 9, а не 11: 11 жмёт эти 16 МБ минутами ради процентов размера.
    const packed = await compress(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })
    await writeFile(`${dest}.br`, packed)
    console.log(`  + ${path}.br (${mb(packed.length)}) — его и отдаёт сервер, когда браузер принимает brotli`)
  }
}

console.log(`
Готово. Локальному dev-серверу больше ничего не нужно.

На VPS эти же файлы кладутся ОДИН раз, рядом с downloads/ (обе папки вне git):
  scp -r "${target.replace(/\\/g, '/')}"/* ВАШ_ХОСТ:/opt/voxgrid/server/dfn3/
Сервер раздаёт их с префиксом /dfn3/ и кэшем на год.`)
