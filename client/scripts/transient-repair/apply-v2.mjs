// Apply the existing event-aware ClickSuppressorV2 after (or before) SmartNet.
// Node 24 type stripping plus the same resolver hook used by smartnet-offline.
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readWav, writeWav } from '../wav.mjs'

if (process.features.typescript !== 'transform') {
  const again = spawnSync(process.execPath, [
    '--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2),
  ], { stdio: 'inherit' })
  process.exit(again.status ?? 1)
}

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (!specifier.startsWith('.')) throw error
      return next(`${specifier}.ts`, context)
    }
  },
})

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = resolve(HERE, '..', '..')
const MODULE = resolve(CLIENT, 'src', 'lib', 'audio', 'clickSuppressionV2.ts')
const { ClickSuppressorV2, CLICK_V2_LOOKAHEAD_MS } = await import(pathToFileURL(MODULE).href)

const [inputPath, outputPath, hintsPath, mode = 'full'] = process.argv.slice(2)
if (!inputPath || !outputPath) {
  console.error('usage: node apply-v2.mjs input.wav output.wav [hints.json] [full|quiet-only]')
  process.exit(2)
}

const { samples, sampleRate } = readWav(await readFile(inputPath))
if (sampleRate !== 48_000) throw new Error(`expected 48 kHz, got ${sampleRate}`)
const hints = !hintsPath || hintsPath === 'none' || hintsPath === '-'
  ? []
  : JSON.parse(await readFile(hintsPath, 'utf8'))
const hintAt = new Map()
for (const hint of hints) {
  const at = Number(hint.at)
  if (!Number.isFinite(at)) continue
  hintAt.set(Math.floor(at / 128) * 128, hint.kind === 'keyboard' ? 'keyboard' : 'pointer')
}

const suppressor = new ClickSuppressorV2(sampleRate, { mode })
const raw = new Float32Array(samples.length)
for (let at = 0; at < samples.length; at += 128) {
  const hint = hintAt.get(at)
  if (hint) suppressor.hintInputNoise(hint)
  const end = Math.min(samples.length, at + 128)
  suppressor.process(samples.subarray(at, end), raw.subarray(at, end))
}

const delay = Math.round((CLICK_V2_LOOKAHEAD_MS / 1000) * sampleRate)
const aligned = new Float32Array(samples.length)
aligned.set(raw.subarray(delay))
await writeFile(outputPath, writeWav(aligned, sampleRate))
await writeFile(`${outputPath}.json`, JSON.stringify({
  mode,
  hints: hints.length,
  detections: suppressor.detections,
  skippedDuringSpeech: suppressor.skippedDuringSpeech,
  delaySamples: delay,
  inputSamples: samples.length,
}, null, 2))
console.log(JSON.stringify({
  output: outputPath,
  mode,
  hints: hints.length,
  detections: suppressor.detections,
  skippedDuringSpeech: suppressor.skippedDuringSpeech,
}))
