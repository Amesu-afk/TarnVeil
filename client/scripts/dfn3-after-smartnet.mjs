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
const fullDir = resolve(here, '../../output/model-comparison-20261201/full')
const outPath = resolve(here, '../../output/model-comparison-20261201/postfilter/dfn3-after-smartnet')
const scenes = process.argv.slice(2)
await mkdir(outPath, { recursive: true })
const deep = await loadDeepFilter()
for (const name of scenes) {
  const smartnet = readWav(await readFile(resolve(fullDir, `${name}--smartnet-v54-clicks-v1.wav`)))
  const { output } = deep.process(smartnet.samples, 95, true)
  await writeFile(resolve(outPath, `${name}.wav`), writeWav(output, 48_000))
  console.log(JSON.stringify({ scene: name }))
}
console.log(JSON.stringify({ out: outPath, scenes: scenes.length }))
