// Research diagnostic: write residual = SmartNet output - clean reference.
// Existing development corpus only; no new voice recording.
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav, writeWav } from './wav.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(child.status ?? 1)
}
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
for (const key of ['--corpus', '--out']) if (!args.get(key)) throw new Error(`Missing ${key}`)
const corpusPath = resolve(args.get('--corpus'))
const outPath = resolve(args.get('--out'))
const corpus = JSON.parse(await readFile(corpusPath, 'utf8'))
const scenes = process.argv.filter((_, index) => process.argv[index - 1] === '--scene')
const selected = new Set(scenes)
if (!selected.size) throw new Error('At least one --scene is required')
const rows = []
for (const scene of corpus.scenes) {
  if (!selected.has(scene.name)) continue
  const clean = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-clean.wav`)))
  const model = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-model.wav`)))
  if (clean.samples.length !== model.samples.length || clean.sampleRate !== 48_000) throw new Error(`Bad scene: ${scene.name}`)
  const residual = new Float32Array(model.samples.length)
  let energy = 0
  for (let i = 0; i < residual.length; i++) {
    residual[i] = model.samples[i] - clean.samples[i]
    energy += residual[i] * residual[i]
  }
  const bytes = writeWav(residual, 48_000)
  const file = `${scene.name}--residual.wav`
  await writeFile(resolve(outPath, file), bytes)
  rows.push({ scene: scene.name, file, rms: Math.sqrt(energy / residual.length), sha256: createHash('sha256').update(bytes).digest('hex') })
  console.log(JSON.stringify(rows.at(-1)))
}
if (rows.length !== selected.size) throw new Error('One or more scenes missing')
await writeFile(resolve(outPath, 'residual-manifest.json'), JSON.stringify({ schema: 'smartnet-residual-examples-v1', corpus: corpusPath, rows }, null, 2) + '\n')
