import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import {
  SMARTNET_BINS,
  SMARTNET_FINE_BINS,
  SMARTNET_SUBFRAMES,
} from './smartnetDsp'
import { SMARTNET_MODEL } from './smartnet'

// The contract is only worth checking against the checkpoint actually shipped,
// so this follows the client instead of naming a file of its own.
const MODEL = join(process.cwd(), 'smartnet-assets', `${SMARTNET_MODEL}.onnx`)
const CONTRACT = JSON.parse(readFileSync(join(process.cwd(), 'smartnet-assets', `${SMARTNET_MODEL}.json`), 'utf8'))

function finite(values: Float32Array<ArrayBufferLike>): boolean {
  for (const value of values) if (!Number.isFinite(value)) return false
  return true
}

describe('SmartNet streaming ONNX contract', () => {
  it('runs consecutive frames and returns recurrent state', async () => {
    const bytes = readFileSync(MODEL)
    expect(bytes.byteLength).toBe(CONTRACT.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(CONTRACT.sha256)
    ort.env.wasm.wasmPaths = pathToFileURL(
      join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/',
    ).href
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'
    const session = await ort.InferenceSession.create(bytes)
    expect([...session.inputNames].sort()).toEqual(Object.keys(CONTRACT.inputs).sort())
    expect([...session.outputNames].sort()).toEqual(Object.keys(CONTRACT.outputs).sort())
    for (const [name, dims] of Object.entries(CONTRACT.inputs)) {
      const meta = session.inputMetadata[session.inputNames.indexOf(name)]
      expect('shape' in meta ? meta.shape : []).toEqual(dims)
    }
    for (const [name, dims] of Object.entries(CONTRACT.outputs)) {
      const meta = session.outputMetadata[session.outputNames.indexOf(name)]
      expect('shape' in meta ? meta.shape : []).toEqual(dims)
    }
    // The recurrent width comes from the model, the way the worker reads it.
    // Writing it here as a number turns a checkpoint swap into a silent
    // mismatch rather than a failure.
    const meta = session.inputMetadata[session.inputNames.indexOf('hidden')]
    const shape = 'shape' in meta ? meta.shape : []
    const hiddenSize = shape[shape.length - 1]
    expect(typeof hiddenSize).toBe('number')
    let hidden: Float32Array<ArrayBufferLike> = new Float32Array(hiddenSize as number)
    let previous: Float32Array<ArrayBufferLike> = new Float32Array(SMARTNET_BINS)

    // Подкадровая модель просит второй, короткий спектр и отвечает на его сетке.
    // Ветка выбирается по САМОМУ графу, как это делает воркер: имя файла и сайдкар
    // могут разойтись с весами, список входов - нет.
    const multires = session.inputNames.includes('fine_spectrum')
    const enhancedDims = multires
      ? [1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]
      : [1, 1, SMARTNET_BINS, 2]

    for (let frame = 0; frame < 12; frame++) {
      const spectrum = new Float32Array(SMARTNET_BINS * 2)
      for (let i = 0; i < spectrum.length; i++) {
        spectrum[i] = Math.sin((frame * spectrum.length + i) * 0.013) * 0.08
      }
      const feed: Record<string, ort.Tensor> = {
        spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenSize as number]),
        previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
      }
      if (multires) {
        const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
        for (let i = 0; i < fine.length; i++) {
          fine[i] = Math.sin((frame * fine.length + i) * 0.017) * 0.06
        }
        feed.fine_spectrum = new ort.Tensor(
          'float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2])
      }
      const outputs = await session.run(feed)
      hidden = outputs.hidden_out.data as Float32Array<ArrayBufferLike>
      previous = outputs.log_magnitude_out.data as Float32Array<ArrayBufferLike>
      expect(outputs.enhanced.dims).toEqual(enhancedDims)
      expect(outputs.hidden_out.dims).toEqual([1, 1, hiddenSize])
      expect(outputs.log_magnitude_out.dims).toEqual([1, SMARTNET_BINS])
      expect(finite(outputs.enhanced.data as Float32Array<ArrayBufferLike>)).toBe(true)
      expect(finite(hidden)).toBe(true)
      expect(finite(previous)).toBe(true)
    }
  }, 120_000)
})
