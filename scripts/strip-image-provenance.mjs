// Снимает с PNG метаданные о происхождении: чанк caBX (контейнер C2PA
// content credentials, который генераторы изображений подписывают и кладут
// внутрь файла) и обычные текстовые/EXIF-блоки.
//
// Переименование файла такие метаданные не убирает — они лежат в байтах.
// Перекодирования здесь нет: пиксельные данные (IDAT) копируются байт в байт
// и сверяются перед записью, так что картинка не теряет качество.
//
// Запуск:  node scripts/strip-image-provenance.mjs [--check] [--tracked] <файл.png>...
//          --check ничего не пишет: падает на C2PA, а про остальные
//          метаданные только сообщает (Adobe ImageReady в android-сплэшах —
//          безобидное наследство, ронять из-за него сборку незачем).
//          --tracked добавляет все отслеживаемые Git PNG без Unix-only xargs.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'

// Подписанный контейнер C2PA — то, ради чего всё это затевалось.
const PROVENANCE = new Set(['caBX'])
// Прочие метаданные: снимаем заодно, но сами по себе поводом для падения не служат.
const METADATA = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf'])
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunks(buffer) {
  const list = []
  let i = 8
  while (i + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(i)
    const type = buffer.toString('latin1', i + 4, i + 8)
    list.push({ type, length, bytes: buffer.subarray(i, i + 12 + length) })
    if (type === 'IEND') break
    i += 12 + length
  }
  return list
}

function pixels(buffer) {
  return Buffer.concat(chunks(buffer).filter((c) => c.type === 'IDAT').map((c) => c.bytes))
}

const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const trackedOnly = args.includes('--tracked')
const explicitFiles = args.filter((a) => a !== '--check' && a !== '--tracked')
const trackedFiles = trackedOnly
  ? execFileSync('git', ['ls-files', '-z', '--', '*.png'])
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
  : []
const files = [...new Set([...explicitFiles, ...trackedFiles])]
let provenanceFound = 0

for (const file of files) {
  // git ls-files перечисляет и удалённые из рабочей копии файлы.
  if (!existsSync(file)) continue
  const data = readFileSync(file)
  if (!data.subarray(0, 8).equals(SIGNATURE)) continue

  const parsed = chunks(data)
  const provenance = parsed.filter((c) => PROVENANCE.has(c.type))
  const metadata = parsed.filter((c) => METADATA.has(c.type))
  const name = relative(process.cwd(), file)
  const describe = (list) => list.map((c) => `${c.type} (${c.length} б)`).join(', ')

  if (checkOnly) {
    if (provenance.length > 0) {
      provenanceFound += 1
      process.stderr.write(`${name}: подписанный провенанс C2PA — ${describe(provenance)}\n`)
    } else if (metadata.length > 0) {
      process.stdout.write(`${name}: прочие метаданные — ${describe(metadata)}\n`)
    }
    continue
  }

  if (provenance.length === 0 && metadata.length === 0) {
    process.stdout.write(`${name}: чисто\n`)
    continue
  }

  const out = Buffer.concat([
    data.subarray(0, 8),
    ...parsed.filter((c) => !PROVENANCE.has(c.type) && !METADATA.has(c.type)).map((c) => c.bytes),
  ])
  // Снимаем только метаданные — пиксели обязаны остаться теми же.
  if (!pixels(data).equals(pixels(out))) throw new Error(`IDAT изменился: ${file}`)
  writeFileSync(file, out)
  process.stdout.write(`${name}: снято ${describe([...provenance, ...metadata])} | ${data.length} → ${out.length} б\n`)
}

if (checkOnly && provenanceFound > 0) {
  process.stderr.write(`${provenanceFound} файл(ов) несут подписанный провенанс C2PA.\n`)
  process.exitCode = 1
}
