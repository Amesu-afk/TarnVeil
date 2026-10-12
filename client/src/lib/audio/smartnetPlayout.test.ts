import { describe, expect, it } from 'vitest'
import { SmartNetPlayout } from './smartnetPlayout'

describe('SmartNet playout sample accounting', () => {
  it('recycles each buffer only after its last source sample, including late and cleared blocks', () => {
    const returned: Float32Array[] = [], p = new SmartNetPlayout(x => returned.push(x))
    const block = new Float32Array(480).fill(.03), input = new Float32Array(128), out = new Float32Array(128)
    for (let i = 0; i < 4; i++) p.appendInput(input)
    p.push(0, block)
    while (p.sourcePosition === null || p.sourcePosition < 480) {
      p.appendInput(input); p.render(out, false)
      if (p.sourcePosition! <= 480) expect(returned).toHaveLength(0)
    }
    p.appendInput(input); p.render(out, false)
    expect(returned).toEqual([block])
    const late = new Float32Array(480), future = new Float32Array(480), reset = new Float32Array(480)
    p.push(-480, late); p.push(5000, future); p.bypass(); p.bypass(); p.push(5000, reset); p.reset(); p.reset()
    expect(returned).toEqual([block, late, future, reset])
  })

  it('returns evicted buffers when the bounded playout queue fills', () => {
    const returned: Float32Array[] = [], p = new SmartNetPlayout(x => returned.push(x))
    const blocks = Array.from({ length: 10 }, () => new Float32Array(480))
    blocks.forEach((block, i) => p.push(i * 480, block))
    expect(returned).toEqual(blocks.slice(0, 2))
    p.reset()
    expect(returned).toEqual(blocks)
  })
  it('counts only the missing suffix of a partially available render quantum', () => {
    const p = new SmartNetPlayout(), out = new Float32Array(128), input = new Float32Array(128).fill(.02)
    for (let i = 0; i < 4; i++) p.appendInput(input)
    p.push(0, new Float32Array(160).fill(.01))
    p.render(out, false)
    expect(p.processedSamples + p.underrunSamples + p.bypassSamples).toBe(0)
    while (p.processedSamples === 0) { p.appendInput(input); p.render(out, false) }
    const availableBefore = p.processedSamples
    p.appendInput(input); p.render(out, false)
    expect(p.processedSamples).toBe(160)
    expect(p.underrunSamples).toBe(out.length - (160 - availableBefore))
    expect(p.underruns).toBe(1)
    expect(p.bypassSamples).toBe(0)
  })

  it('counts bypass separately from underruns and resets every counter', () => {
    const p = new SmartNetPlayout(), out = new Float32Array(128), input = new Float32Array(128).fill(.02)
    p.appendInput(input); p.render(out, true)
    expect(p.bypassSamples).toBe(128)
    expect(p.underrunSamples).toBe(0)
    expect(p.underruns).toBe(0)
    p.reset()
    expect(p.bypassSamples + p.processedSamples + p.underrunSamples + p.underruns + p.lateBlocks).toBe(0)
    expect(p.started).toBe(false)
  })
})
