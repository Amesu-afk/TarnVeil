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
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const compress = promisify(brotliCompress)

const SOURCE = 'https://cdn.mezon.ai/AI/models/datas/noise_suppression/deepfilternet3'
// sha256 закреплены: wasm исполняется в браузере, а модель из .tar.gz гоняет ONNX.
// Подмена на CDN или битый ответ не должны тихо доехать до прод-статика — как у
// SmartNet, где веса проверяются по хэшу и на сборке, и в смоук-тесте деплоя.
const FILES = [
  // wasm сжимаем сами: чужой CDN отдаёт его без сжатия все 16 МБ, brotli делает ~3,2 МБ.
  {
    path: 'v3/pkg/df_bg.wasm',
    brotli: true,
    sha256: '440b5d12b6ea7d95008736f844221d7874ee15de5cb10d3015002470fdba0432'
  },
  // модель уже .tar.gz — сжимать повторно нечего.
  {
    path: 'v3/models/DeepFilterNet3_onnx.tar.gz',
    brotli: false,
    sha256: 'c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616'
  },
]

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
// НЕ public/: оттуда Vite унёс бы эти 24 МБ в dist, а установщики десктопа — внутрь себя.
// dev-серверу этот путь подставляет плагин dfn3DevAssets из vite.config.ts.
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dfn3-assets')

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} МБ`
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function alreadyThere(file, expected, expectedSha) {
  try {
    if ((await stat(file)).size !== expected) return false
    const { readFile } = await import('node:fs/promises')
    return sha256(await readFile(file)) === expectedSha
  } catch {
    return false
  }
}

console.log(`Ассеты DeepFilterNet 3 → ${target}`)
for (const { path, brotli, sha256: expectedSha } of FILES) {
  const dest = join(target, path)
  await mkdir(dirname(dest), { recursive: true })

  const response = await fetch(`${SOURCE}/${path}`)
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const actualSha = sha256(bytes)
  if (actualSha !== expectedSha) {
    throw new Error(`${path}: SHA-256 не совпал с закреплённым (${actualSha}); файл не записан`)
  }

  if (await alreadyThere(dest, bytes.length, expectedSha)) {
    console.log(`  = ${path} (${mb(bytes.length)}, уже на месте, SHA-256 ок)`)
  } else {
    await writeFile(dest, bytes)
    console.log(`  + ${path} (${mb(bytes.length)}, SHA-256 ок)`)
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
