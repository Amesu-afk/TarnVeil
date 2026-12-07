import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { readWav, writeWav } from './wav.mjs'
import { loadDeepFilter } from './voice-robustness/deepfilter-offline.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const here = dirname(fileURLToPath(import.meta.url))
const corpusPath = resolve(here, '../../output/transient-repair-20261106/corpus.json')
const outPath = resolve(here, '../../output/model-comparison-20261201/dfn3')
const corpus = JSON.parse(await readFile(corpusPath, 'utf8'))
const scenes = process.argv.slice(2)
const selected = new Set(scenes)
await mkdir(outPath, { recursive: true })
const deep = await loadDeepFilter()
const rows = []
for (const scene of corpus.scenes) {
  if (selected.size && !selected.has(scene.name)) continue
  const input = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-input.wav`)))
  const { output } = deep.process(input.samples, 95, true)
  const bytes = writeWav(output, 48_000)
  await writeFile(resolve(outPath, `${scene.name}.wav`), bytes)
  rows.push(scene.name)
  console.log(JSON.stringify({ scene: scene.name, samples: output.length }))
}
console.log(JSON.stringify({ out: outPath, scenes: rows.length }))
