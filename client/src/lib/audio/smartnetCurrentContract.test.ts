import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as ort from 'onnxruntime-web/wasm'
import { SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_HOP, SMARTNET_SUBFRAMES, SmartNetMultiresStft } from './smartnetDsp'
import { SMARTNET_MODEL } from './smartnet'
import reference from './__fixtures__/smartnet-current-pytorch.json'

const modelPath = join(process.cwd(), 'smartnet-assets', `${reference.model}.onnx`)

// An independent PyTorch reference generated from the current checkpoint. This
// covers the actual model, both STFT grids, the recurrent state and overlap-add.
describe('current SmartNet streaming contract', () => {
  it.skipIf(!existsSync(modelPath))('matches the current checkpoint on a continuous signal', async () => {
    expect(SMARTNET_MODEL).toBe(reference.model)
    const bytes = readFileSync(modelPath)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(reference.modelSha256)
    ort.env.wasm.wasmPaths = pathToFileURL(join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/').href
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    const session = await ort.InferenceSession.create(bytes)
    const source = new Float32Array(reference.samples)
    for (let i = 0; i < source.length; i++) {
      const tone = .22 * Math.sin(i * .031) + .11 * Math.sin(i * .211 + .7)
      const click = i >= 2400 && i < 2404 ? .55 : 0
      const noise = .02 * Math.sin(i * 1.7 + Math.cos(i * .37) * 3.1)
      source[i] = .35 * (tone + click + noise)
    }
    const grid = new SmartNetMultiresStft()
    const spectrum = new Float32Array(SMARTNET_BINS * 2)
    const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
    let hidden: Float32Array<ArrayBufferLike> = new Float32Array(512)
    let previous: Float32Array<ArrayBufferLike> = new Float32Array(SMARTNET_BINS)
    const output = new Float32Array(reference.samples), block = new Float32Array(SMARTNET_HOP)
    for (let at = 0; at < source.length; at += SMARTNET_HOP) {
      grid.analyze(source.subarray(at, at + SMARTNET_HOP), spectrum, fine)
      const result = await session.run({
        spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [1, 1, 512]),
        previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
        fine_spectrum: new ort.Tensor('float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
      })
      hidden = result.hidden_out.data as Float32Array<ArrayBufferLike>
      previous = result.log_magnitude_out.data as Float32Array<ArrayBufferLike>
      grid.synthesize(result.enhanced.data as Float32Array, block)
      output.set(block, at)
    }
    const expected = Buffer.from(reference.expected_base64, 'base64')
    expect(expected.byteLength).toBe(output.length * 4)
    let maximum = 0, steadyMaximum = 0
    for (let i = 0; i < output.length; i++) {
      const difference = Math.abs(output[i] - expected.readFloatLE(i * 4))
      maximum = Math.max(maximum, difference)
      if (i >= 304) steadyMaximum = Math.max(steadyMaximum, difference)
    }
    // The overlap-add divisor is tiny in the pre-capture prefix. Bound it
    // separately from the samples at and after the input source origin.
    expect(maximum).toBeLessThan(5e-5)
    expect(steadyMaximum).toBeLessThan(1e-5)
    await session.release()
  }, 120_000)
})
