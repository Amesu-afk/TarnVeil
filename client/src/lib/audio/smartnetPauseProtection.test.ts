import { describe, expect, it } from 'vitest'
import { SmartNetPauseProtection } from './smartnetPauseProtection'

describe('SmartNet frozen pause protection', () => {
  const gate = () => new SmartNetPauseProtection(.5, false, true, true)
  it('keeps VAD loss optional and preserves unknown output until model evidence arrives', () => {
    const g = gate(), input = new Float32Array(128).fill(1e-30), output = new Float32Array(128)
    g.render(input, output, 1000)
    expect(output).toEqual(input)
    expect(g.unknownSamples).toBe(128)
    expect(g.observeVad(.5, 1)).toBe(false)
    expect(g.vadStatus).toBe('unavailable')
    g.render(input, output, 1128)
    expect(output).toEqual(input)
    expect(g.fallbackSamples).toBe(0)
    g.reset()
    expect(g.failed).toBeNull()
    expect(g.vadStatus).toBe('pending')
    expect(g.observeVad(.5, 0)).toBe(true)
    expect(g.observeSmartNet(.1, 0)).toBe(true)
  })
  it('attenuates confirmed pauses by18dB without changing protected speech', () => {
    for (const speech of [false, true]) {
      const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
      for (let i = 0; i < 100; i++) { g.observeVad(speech ? .5 : 0, i); g.observeSmartNet(speech ? .1 : 0, i) }
      g.render(input, output, 5000)
      const expected = Math.fround(input[0] * (speech ? 1 : 10 ** (-18 / 20)))
      expect(output.every(v => v === expected)).toBe(true)
      g.render(input, output, 5128, true)
      expect(output).toEqual(input)
    }
  })
  it('keeps320ms speech tails and5ms fades at both boundaries', () => {
    const g = gate()
    g.observeVad(0, 0); g.observeVad(.5, 1)
    const start = 1536, end = 3072 + 15360
    expect(g.gainAt(start - 240)).toBe(g.floor)
    expect(g.gainAt(start)).toBe(1)
    expect(g.gainAt(start - 120)).toBeCloseTo((1 + g.floor) / 2)
    expect(g.gainAt(end - 1)).toBe(1)
    expect(g.gainAt(end + 120)).toBeCloseTo((1 + g.floor) / 2)
    expect(g.gainAt(end + 240)).toBe(g.floor)
  })
  it('permits only invariant unity and exact zero before classification arrives', () => {
    const g = gate(), input = new Float32Array([0, 1e-30, -.02]), output = new Float32Array(3)
    g.render(input, output, 1000)
    expect(output).toEqual(input)
    expect(g.stats().invariantZeroSamples).toBe(1)
    expect(g.unknownSamples).toBe(2)
    g.observeVad(.5, 0)
    g.render(input, output, 1100)
    expect(output).toEqual(input)
    expect(g.stats().protectedUnitySamples).toBe(3)
  })
  it('reconnects VAD after a failure without touching the model head', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    g.vadUnavailable('vad-failure')
    expect(g.failed).toBeNull()
    expect(g.vadStatus).toBe('unavailable')
    g.reconnectVad()
    expect(g.vadStatus).toBe('pending')
    expect(g.observeVad(.5, 0)).toBe(true)
    expect(g.vadStatus).toBe('active')
    g.render(input, output, 5000)
    expect(output).toEqual(input)
  })

  it('degrades to the model head when VAD is unavailable and still attenuates pauses', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    g.vadUnavailable('vad-timeout')
    for (let i = 0; i < 20; i++) g.observeSmartNet(0, i)
    g.render(input, output, 5000)
    expect(output[0]).toBeCloseTo(Math.fround(input[0] * g.floor), 6)
    expect(g.fallbackSamples).toBe(0)
  })

  it('keeps the gate fail-open until the first VAD result after connecting', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    for (let i = 0; i < 20; i++) g.observeSmartNet(0, i)
    g.render(input, output, 5000)
    expect(output).toEqual(input)
    expect(g.unknownSamples).toBe(128)
  })

  it('keeps fail-open when the model sequence is broken and only VAD resynchronises', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    g.fail('nn-sequence')
    g.reconnectVad()
    expect(g.failed).toBe('nn-sequence')
    g.render(input, output, 5000)
    expect(output).toEqual(input)
  })

  it('does not let a three-frame click-like classifier burst open a speech span', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    for (let i = 0; i < 20; i++) g.observeVad(0, i)
    for (let i = 0; i < 3; i++) g.observeSmartNet(.2, i)
    for (let i = 3; i < 20; i++) g.observeSmartNet(0, i)
    g.render(input, output, 5000)
    expect(output[0]).toBeCloseTo(Math.fround(input[0] * g.floor), 6)
  })
  it('still protects sustained classifier-only speech of four frames or more', () => {
    const g = gate(), input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    for (let i = 0; i < 20; i++) g.observeVad(0, i)
    for (let i = 0; i < 8; i++) g.observeSmartNet(.2, i)
    for (let i = 8; i < 20; i++) g.observeSmartNet(0, i)
    g.render(input, output, 5000)
    expect(output).toEqual(input)
  })
})
