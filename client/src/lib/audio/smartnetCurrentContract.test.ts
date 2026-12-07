import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as ort from 'onnxruntime-web/wasm'
import { SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_HOP, SMARTNET_SUBFRAMES, SmartNetMultiresStft } from './smartnetDsp'
import { SMARTNET_MODEL } from './smartnet'
import reference from './__fixtures__/smartnet-current-pytorch.json'

const modelPath = join(process.cwd(), 'smartnet-assets', `${reference.model}.onnx`)
const contractPath = join(process.cwd(), 'smartnet-assets', `${reference.model}.json`)
const contract = JSON.parse(readFileSync(contractPath, 'utf8'))

// An independent PyTorch reference generated from the current checkpoint. This
// covers the actual model, both STFT grids, the recurrent state and overlap-add.
describe('current SmartNet streaming contract', () => {
  it('pins the shipped model identity and graph contract', () => {
    expect(SMARTNET_MODEL).toBe(reference.model)
    expect(contract.model).toBe(reference.model)
    expect(contract.file).toBe(`${reference.model}.onnx`)
    expect(contract.sha256).toBe(reference.modelSha256)
    expect(contract.checkpointSha256).toBe(reference.checkpointSha256)
    expect(contract.analysis).toEqual({ nFft: 1024, winLength: 960, hop: 480, bins: SMARTNET_BINS })
    expect(contract.synthesis).toEqual({ subframes: SMARTNET_SUBFRAMES, nFft: 512, winLength: 480, hop: 240, bins: SMARTNET_FINE_BINS, delaySamples: 304 })
    expect(contract.inputs.spectrum).toEqual([1, 1, SMARTNET_BINS, 2])
    expect(contract.inputs.fine_spectrum).toEqual([1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
    expect(contract.inputs.hidden).toEqual([1, 1, 512])
    expect(contract.inputs.previous_log_magnitude).toEqual([1, SMARTNET_BINS])
    expect(contract.outputs.enhanced).toEqual([1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
    expect(contract.outputs.hidden_out).toEqual([1, 1, 512])
    expect(contract.outputs.log_magnitude_out).toEqual([1, SMARTNET_BINS])
    expect(contract.outputs.auxiliary_logits).toEqual([1, 1, 3])
    expect(contract.auxiliaryOutputs).toEqual({ 0: 'speech', 1: 'transient', 2: 'interferer' })
  })

  it('matches the current checkpoint on a continuous signal', async () => {
    const bytes = readFileSync(modelPath)
    expect(bytes.byteLength).toBe(contract.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(contract.sha256)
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
