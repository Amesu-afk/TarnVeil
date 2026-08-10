import { describe, expect, it } from 'vitest'
import { RNNOISE_FRAME, RnnoiseFrameAdapter } from './rnnoiseDsp'

describe('RNNoise frame adapter', () => {
  it('keeps 16 ms Smart blocks continuous across 10 ms RNNoise frames', () => {
    const adapter = new RnnoiseFrameAdapter((input, output) => output.set(input))
    const blockSize = 768
    const input = Float32Array.from({ length: blockSize * 20 }, (_, index) => index + 1)
    const output = new Float32Array(input.length)

    for (let offset = 0; offset < input.length; offset += blockSize) {
      adapter.process(
        input.subarray(offset, offset + blockSize),
        output.subarray(offset, offset + blockSize),
      )
    }

    for (let index = 0; index < RNNOISE_FRAME; index++) expect(output[index]).toBe(0)
    for (let index = RNNOISE_FRAME; index < output.length; index++) {
      expect(output[index]).toBe(input[index - RNNOISE_FRAME])
    }
  })

  it('resets buffered audio between microphone captures', () => {
    const adapter = new RnnoiseFrameAdapter((input, output) => output.set(input))
    const first = new Float32Array(768).fill(0.5)
    adapter.process(first, new Float32Array(first.length))
    adapter.reset()

    const silence = new Float32Array(768)
    const output = new Float32Array(silence.length)
    adapter.process(silence, output)
    expect(output.every((sample) => sample === 0)).toBe(true)
  })
})
