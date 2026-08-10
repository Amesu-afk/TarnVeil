import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import { BINS } from './gtcrnDsp'

const ASSETS = join(process.cwd(), 'gtcrn-assets')
const GTCRN = join(ASSETS, 'gtcrn_simple.onnx')
const NEAR_FIELD = join(ASSETS, 'nearfield_refiner.onnx')
const READY = existsSync(GTCRN) && existsSync(NEAR_FIELD)

const finite = (values: Float32Array<ArrayBufferLike>) => {
  for (const value of values) if (!Number.isFinite(value)) return false
  return true
}

describe('Smart GTCRN + near-field streaming contract', () => {
  it.skipIf(!READY)('runs both ONNX stages with recurrent state in onnxruntime-web', async () => {
    ort.env.wasm.wasmPaths = pathToFileURL(
      join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist') + '/',
    ).href
    ort.env.wasm.numThreads = 1
    ort.env.logLevel = 'error'

    const gtcrn = await ort.InferenceSession.create(readFileSync(GTCRN))
    const nearField = await ort.InferenceSession.create(readFileSync(NEAR_FIELD))
    let conv: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 16 * 16 * 33)
    let tra: Float32Array<ArrayBufferLike> = new Float32Array(2 * 3 * 1 * 1 * 16)
    let inter: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 33 * 16)
    let hidden: Float32Array<ArrayBufferLike> = new Float32Array(2 * 1 * 144)

    for (let frame = 0; frame < 40; frame++) {
      const mix = new Float32Array(BINS * 2)
      for (let i = 0; i < mix.length; i++) {
        mix[i] = Math.sin((frame * mix.length + i) * 0.017) * 0.08
      }
      const base = await gtcrn.run({
        mix: new ort.Tensor('float32', mix, [1, BINS, 1, 2]),
        conv_cache: new ort.Tensor('float32', conv, [2, 1, 16, 16, 33]),
        tra_cache: new ort.Tensor('float32', tra, [2, 3, 1, 1, 16]),
        inter_cache: new ort.Tensor('float32', inter, [2, 1, 33, 16]),
      })
      conv = base.conv_cache_out.data as Float32Array
      tra = base.tra_cache_out.data as Float32Array
      inter = base.inter_cache_out.data as Float32Array
      const refined = await nearField.run({
        mixture_spec: new ort.Tensor('float32', mix, [1, BINS, 2]),
        safe_spec: new ort.Tensor('float32', base.enh.data as Float32Array, [1, BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [2, 1, 144]),
      })
      hidden = refined.hidden_out.data as Float32Array

      expect(refined.enhanced_spec.dims).toEqual([1, BINS, 2])
      expect(refined.hidden_out.dims).toEqual([2, 1, 144])
      expect(finite(refined.enhanced_spec.data as Float32Array<ArrayBufferLike>)).toBe(true)
      expect(finite(refined.hidden_out.data as Float32Array<ArrayBufferLike>)).toBe(true)
      const probability = Number(refined.near_probability.data[0])
      const strength = Number(refined.applied_strength.data[0])
      expect(probability).toBeGreaterThanOrEqual(0)
      expect(probability).toBeLessThanOrEqual(1)
      expect(strength).toBeGreaterThanOrEqual(0.15 - 1e-6)
      expect(strength).toBeLessThanOrEqual(0.70 + 1e-6)
    }
  }, 120_000)
})
