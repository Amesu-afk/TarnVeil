import { describe, expect, it } from 'vitest'
import { SmartNetVadResampler, SMARTNET_VAD_FILTER_DELAY_SAMPLES } from './smartnetVadResampler'

function tone(hz: number, length = 48000): Float32Array {
  return Float32Array.from({ length }, (_, i) => .02 * Math.sin(2 * Math.PI * hz * i / 48000))
}
function rms(value: Float32Array): number {
  return Math.sqrt(value.reduce((sum, x) => sum + x * x, 0) / value.length)
}

describe('causal VAD resampler', () => {
  it('preserves state across VAD-sized blocks and reset restores the initial state', () => {
    const input = tone(1300, 1536 * 3), original = input.slice()
    const whole = new Float32Array(input.length / 3), streamed = new Float32Array(input.length / 3)
    const a = new SmartNetVadResampler(), b = new SmartNetVadResampler()
    a.process(input, whole)
    for (let i = 0; i < 3; i++) b.process(input.subarray(i * 1536, (i + 1) * 1536), streamed.subarray(i * 512, (i + 1) * 512))
    expect(streamed).toEqual(whole)
    expect(input).toEqual(original)
    b.reset(); const restarted = new Float32Array(512); b.process(input.subarray(0, 1536), restarted)
    expect(restarted).toEqual(whole.subarray(0, 512))
    expect(SMARTNET_VAD_FILTER_DELAY_SAMPLES).toBe(31)
  })

  it('preserves a 1 kHz tone and rejects the 12 kHz alias', () => {
    const low = tone(1000), high = tone(12000)
    const lowOut = new Float32Array(low.length / 3), highOut = new Float32Array(high.length / 3)
    new SmartNetVadResampler().process(low, lowOut)
    new SmartNetVadResampler().process(high, highOut)
    expect(rms(lowOut.subarray(100))).toBeCloseTo(rms(low), 4)
    expect(rms(highOut.subarray(100)) / rms(high)).toBeLessThan(.001)
  })

  it('puts the 31-sample delay on the source grid with decimation phase 1', () => {
    const first = new Float32Array(1536), second = new Float32Array(1536), phased = new Float32Array(1024)
    first[93] = .02
    const r = new SmartNetVadResampler()
    r.process(first, phased.subarray(0, 512), 1); r.process(second, phased.subarray(512), 1)
    const aligned = new Float32Array(512), whole = Math.floor(SMARTNET_VAD_FILTER_DELAY_SAMPLES / 3)
    aligned.set(phased.subarray(whole, whole + 512)); aligned.set(phased.subarray(512, 512 + whole), 512 - whole)
    let peak = 0
    for (let i = 1; i < aligned.length; i++) if (aligned[i] > aligned[peak]) peak = i
    expect(peak).toBe(31)
    expect(aligned[31]).toBeCloseTo(.02 * .2999904752, 8)
  })

  it('rejects incomplete groups, mismatched output buffers and invalid phases', () => {
    const r = new SmartNetVadResampler()
    expect(() => r.process(new Float32Array(4), new Float32Array(2))).toThrow('shape')
    expect(() => r.process(new Float32Array(6), new Float32Array(1))).toThrow('shape')
    expect(() => r.process(new Float32Array(6), new Float32Array(2), 3)).toThrow('phase')
  })
})
