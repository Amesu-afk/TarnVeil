import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { readWav, writeWav } from './wav.mjs'
import Module from '../gtcrn-assets/rnnoise.mjs'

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
const outPath = resolve(here, '../../output/model-comparison-20261201/postfilter/rnnoise')
const scenes = process.argv.slice(2)
await mkdir(outPath, { recursive: true })
const wasm = await Module({ locateFile: () => new URL('../gtcrn-assets/rnnoise.wasm', import.meta.url).href })
const frameSize = wasm._rnnoise_get_frame_size()
const state = wasm._rnnoise_create(0)
if (!state) throw new Error('rnnoise_create returned null')
const inPtr = wasm._malloc(frameSize * 4)
const outPtr = wasm._malloc(frameSize * 4)
const inBuf = new Float32Array(wasm.HEAPF32.buffer, inPtr, frameSize)
const outBuf = new Float32Array(wasm.HEAPF32.buffer, outPtr, frameSize)
const rows = []
for (const name of scenes) {
  const input = readWav(await readFile(resolve(fullDir, `${name}--smartnet-v54-clicks-v1.wav`)))
  const output = new Float32Array(input.samples.length)
  for (let at = 0; at < input.samples.length; at += frameSize) {
    const length = Math.min(frameSize, input.samples.length - at)
    inBuf.set(input.samples.subarray(at, at + length))
    wasm._rnnoise_process_frame(state, outPtr, inPtr)
    output.set(outBuf.subarray(0, length), at)
  }
  const bytes = writeWav(output, 48_000)
  await writeFile(resolve(outPath, `${name}.wav`), bytes)
  rows.push(name)
  console.log(JSON.stringify({ scene: name, frames: input.samples.length / frameSize }))
}
wasm._free(inPtr); wasm._free(outPtr); wasm._rnnoise_destroy(state)
console.log(JSON.stringify({ out: outPath, scenes: rows.length }))
