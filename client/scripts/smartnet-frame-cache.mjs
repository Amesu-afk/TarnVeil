// Accelerate experimental checkpoint selection while retaining production DSP.
// Native/GPU inference is a screening tool; confirm chosen ONNX with quality-audit.
import { spawnSync } from 'node:child_process'
import { readFile, mkdir, writeFile, unlink } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav, writeWav } from './wav.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(child.status ?? 1)
}
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })
const { SmartNetMultiresStft } = await import('../src/lib/audio/smartnetDsp.ts')
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
const mode = args.get('--mode'), casesPath = resolve(args.get('--cases')), out = resolve(args.get('--out'))
const cases = JSON.parse(await readFile(casesPath, 'utf8')).cases
const safeId = /^[a-zA-Z0-9_-]+$/
if (!['analyze', 'synthesize'].includes(mode) || !cases?.length || cases.some(x => !safeId.test(x.id)) || new Set(cases.map(x => x.id)).size !== cases.length) throw new Error('Invalid mode or cases')
await mkdir(out, { recursive: true })
const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength)
const floats = buffer => new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))
if (mode === 'analyze') {
  const manifest = []
  for (const scene of cases) {
    const wav = readWav(await readFile(resolve(dirname(casesPath), scene.input)))
    if (wav.sampleRate !== 48000 || !wav.samples.every(Number.isFinite)) throw new Error('Invalid input')
    const frames = Math.ceil(wav.samples.length / 480), long = new Float32Array(frames * 1026), fine = new Float32Array(frames * 1028)
    const dsp = new SmartNetMultiresStft()
    for (let at = 0; at < frames; at++) {
      const block = new Float32Array(480); block.set(wav.samples.subarray(at * 480, (at + 1) * 480))
      dsp.analyze(block, long.subarray(at * 1026, (at + 1) * 1026), fine.subarray(at * 1028, (at + 1) * 1028))
    }
    await writeFile(resolve(out, `${scene.id}-long.f32`), bytes(long))
    await writeFile(resolve(out, `${scene.id}-fine.f32`), bytes(fine))
    manifest.push({ ...scene, frames, samples: wav.samples.length })
  }
  await writeFile(resolve(out, 'frames.json'), JSON.stringify({ casesPath, cases: manifest }, null, 2))
  console.log(JSON.stringify({ scenes: manifest.length, output: out }))
} else {
  const spectra = resolve(args.get('--spectra')), levels = (args.get('--levels') ?? '0,15,30').split(',').map(Number)
  for (const scene of cases) for (const level of levels) {
    const fine = floats(await readFile(resolve(spectra, `${scene.id}-${level}.f32`))), frames = fine.length / 1028
    if (!Number.isInteger(frames) || !fine.every(Number.isFinite)) throw new Error('Invalid enhanced spectrum')
    const dsp = new SmartNetMultiresStft(), wave = new Float32Array(frames * 480)
    for (let at = 0; at < frames; at++) dsp.synthesize(fine.subarray(at * 1028, (at + 1) * 1028), wave.subarray(at * 480, (at + 1) * 480))
    await writeFile(resolve(out, `${scene.id}-${level}.wav`), writeWav(wave, 48000))
    // Optional compaction for newly generated, reproducible experiment spectra.
    // Retain the source spectrum if WAV writing failed; the default keeps it.
    if (args.get('--remove-spectra') === 'true') await unlink(resolve(spectra, `${scene.id}-${level}.f32`))
  }
  console.log(JSON.stringify({ scenes: cases.length, levels, output: out }))
}
