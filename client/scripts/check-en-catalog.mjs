import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { findIssues } from './en-catalog-rules.mjs'
import { collectCatalog } from './generate-en-catalog.mjs'

const clientRoot = resolve(import.meta.dirname, '..')
const generatedPath = resolve(clientRoot, 'src', 'i18n', 'en.generated.json')
const overridesPath = resolve(clientRoot, 'src', 'i18n', 'en.overrides.json')

const generated = JSON.parse(await readFile(generatedPath, 'utf8'))
const overrides = JSON.parse(await readFile(overridesPath, 'utf8'))
const sourceValues = await collectCatalog()
const sourceSet = new Set(sourceValues)
const errors = []

for (const source of sourceValues) {
  if (!(source in generated)) errors.push(`English translation is missing for source string: ${source}`)
}
for (const source of Object.keys(generated)) {
  if (!sourceSet.has(source)) errors.push(`Stale English translation has no source string: ${source}`)
}

for (const [source, translation] of Object.entries(overrides)) {
  if (!(source in generated)) errors.push(`Override source is missing from generated catalog: ${source}`)
  else if (generated[source] !== translation) errors.push(`Generated catalog does not apply the reviewed override: ${source}`)
}

for (const [source, translation] of Object.entries(generated)) {
  errors.push(...findIssues(source, translation))
}

if (errors.length > 0) {
  process.stderr.write(`${errors.join('\n')}\n${errors.length} problem(s) found.\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`English catalog check passed: ${Object.keys(generated).length} entries, ${Object.keys(overrides).length} reviewed overrides.\n`)
}
