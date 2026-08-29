import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { normalizeTranslation } from './en-catalog-rules.mjs'

const clientRoot = resolve(import.meta.dirname, '..')
const sourceRoot = join(clientRoot, 'src')
const outputFile = join(sourceRoot, 'i18n', 'en.generated.json')
const overridesFile = join(sourceRoot, 'i18n', 'en.overrides.json')
const cyrillic = /\p{Script=Cyrillic}/u

function canonicalize(value) {
  return value.replace(/\s+/g, ' ').trim()
}

function templateText(node) {
  let value = node.head.text
  node.templateSpans.forEach((span, index) => {
    value += `{${index}}${span.literal.text}`
  })
  return value
}

async function sourceFiles(dir) {
  const result = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'vendor' && entry.name !== 'i18n') result.push(...(await sourceFiles(path)))
      continue
    }
    if (!/\.tsx?$/.test(entry.name) || entry.name.includes('.test.')) continue
    result.push(path)
  }
  return result
}

export async function collectCatalog() {
  const catalog = new Set()
  for (const path of await sourceFiles(sourceRoot)) {
    const source = await readFile(path, 'utf8')
    const sourceFile = ts.createSourceFile(
      relative(sourceRoot, path),
      source,
      ts.ScriptTarget.Latest,
      true,
      extname(path) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    )
    const visit = (node) => {
      let value = null
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
        value = node.text
      } else if (ts.isTemplateExpression(node)) {
        value = templateText(node)
      }
      if (value && cyrillic.test(value)) catalog.add(canonicalize(value))
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  }
  return [...catalog].filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'))
}

async function translateBatch(batch, attempt = 0) {
  const source = batch.map((value, index) => `[[TV${index}]] ${value}`).join('\n')
  try {
    const response = await fetch('https://translate.googleapis.com/translate_a/single', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ client: 'gtx', sl: 'ru', tl: 'en', dt: 't', q: source }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    const translated = data[0].map((part) => part[0]).join('')
    const result = Array(batch.length).fill(null)
    const matches = [...translated.matchAll(/\[\[TV(\d+)\]\]\s*([\s\S]*?)(?=\n\[\[TV\d+\]\]|$)/g)]
    for (const match of matches) result[Number(match[1])] = canonicalize(match[2])
    if (result.some((value) => !value)) throw new Error('translation markers were not preserved')
    return result
  } catch (error) {
    if (attempt >= 4) throw error
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 800 * 2 ** attempt))
    return translateBatch(batch, attempt + 1)
  }
}

function makeBatches(values) {
  const batches = []
  let batch = []
  let size = 0
  for (const value of values) {
    if (batch.length && (batch.length >= 24 || size + value.length > 4_000)) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(value)
    size += value.length
  }
  if (batch.length) batches.push(batch)
  return batches
}

// Автоперевод выправляется механически (невидимые управляющие символы, тире),
// а вычитанные человеком формулировки кладутся поверх как есть.
function buildOrdered(sourceValues, current, overrides) {
  const entries = sourceValues
    .filter((source) => current[source])
    .map((source) => [source, source in overrides ? overrides[source] : normalizeTranslation(source, current[source])])
  return Object.fromEntries(entries)
}

async function main() {
  const sourceValues = await collectCatalog()
  await mkdir(dirname(outputFile), { recursive: true })
  let current = {}
  try {
    current = JSON.parse(await readFile(outputFile, 'utf8'))
  } catch {
    // First generation has no cache yet.
  }

  // Автоперевод — только черновой источник. Проверенные человеком формулировки
  // хранятся отдельно, чтобы повторная генерация не возвращала буквальные и
  // двусмысленные переводы вроде «акустической заводки» -> "acoustic winding".
  const overrides = JSON.parse(await readFile(overridesFile, 'utf8'))
  for (const [source, translation] of Object.entries(overrides)) {
    if (!sourceValues.includes(source)) throw new Error(`English override has no source string: ${source}`)
    current[source] = translation
  }

  const missing = sourceValues.filter((value) => !current[value])
  const batches = makeBatches(missing)
  let completed = 0

  for (let offset = 0; offset < batches.length; offset += 4) {
    const slice = batches.slice(offset, offset + 4)
    const translated = await Promise.all(slice.map((batch) => translateBatch(batch)))
    slice.forEach((batch, batchIndex) => {
      batch.forEach((source, valueIndex) => {
        current[source] = translated[batchIndex][valueIndex]
      })
      completed += batch.length
    })
    await writeFile(outputFile, `${JSON.stringify(buildOrdered(sourceValues, current, overrides), null, 2)}\n`, 'utf8')
    process.stdout.write(`Translated ${completed}/${missing.length}\n`)
  }

  const ordered = buildOrdered(sourceValues, current, overrides)
  await writeFile(outputFile, `${JSON.stringify(ordered, null, 2)}\n`, 'utf8')
  process.stdout.write(`English catalog: ${Object.keys(ordered).length} entries -> ${relative(clientRoot, outputFile)}\n`)
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null
if (invokedPath === import.meta.url) await main()
