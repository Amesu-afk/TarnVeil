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

describe('SmartNet confident deep pause', () => {
  const deepGate = (options: { floorDb?: number; afterFrames?: number; lowShelfDb?: number; lowShelfHz?: number } = {}) =>
    new SmartNetPauseProtection(.5, false, true, true, {
      floorDb: 30, lowShelfDb: 6, lowShelfHz: 500, afterFrames: 6, ...options,
    })
  const silence = (g: SmartNetPauseProtection, frames: number) => {
    for (let i = 0; i < frames; i++) { g.observeVad(0, i); g.observeSmartNet(0, i) }
  }
  const constantBlock = (length: number, value = .02) => new Float32Array(length).fill(value)
  const rms = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length)

  it('engages the deep floor only after six frames of agreement', () => {
    const g = deepGate({ lowShelfDb: 0 })
    for (let i = 0; i < 5; i++) { g.observeVad(0, i); g.observeSmartNet(0, i) }
    expect(g.stats().deepSpans).toBe(0)
    for (let i = 5; i < 60; i++) { g.observeVad(0, i); g.observeSmartNet(0, i) }
    const input = constantBlock(10_000), output = new Float32Array(input.length)
    g.render(input, output, 8_000)
    expect(g.stats().deepSamples).toBeGreaterThan(8_000)
    expect(output[output.length - 1]).toBeCloseTo(.02 * 10 ** (-30 / 20), 5)
  })

  it('supports the conservative 24 dB QA floor without a low shelf', () => {
    const g = deepGate({ floorDb: 24, lowShelfDb: 0 })
    silence(g, 60)
    const input = constantBlock(10_000), output = new Float32Array(input.length)
    g.render(input, output, 8_000)
    expect(g.stats().deepSamples).toBeGreaterThan(0)
    expect(g.stats().shelfSamples).toBe(0)
    expect(g.deepGainAt(17_999)).toBeCloseTo(10 ** (-24 / 20), 6)
    expect(output[output.length - 1]).toBeCloseTo(.02 * 10 ** (-24 / 20), 4)
  })

  it('stays at the proven 18 dB floor when VAD is unavailable', () => {
    const g = deepGate({ lowShelfDb: 0 })
    g.vadUnavailable('vad-timeout')
    for (let i = 0; i < 30; i++) g.observeSmartNet(0, i)
    const input = constantBlock(4_400), output = new Float32Array(input.length)
    g.render(input, output, 9_000)
    expect(g.stats().deepSamples).toBe(0)
    expect(output[output.length - 1]).toBeCloseTo(.02 * g.floor, 6)
  })

  it('never deepens when the classifier says speech', () => {
    const g = deepGate({ lowShelfDb: 0 })
    for (let i = 0; i < 30; i++) { g.observeVad(.9, i); g.observeSmartNet(0, i) }
    const output = new Float32Array(128)
    g.render(constantBlock(128), output, 50_000)
    expect(g.stats().deepSpans).toBe(0)
    expect(g.stats().deepSamples).toBe(0)
  })

  it('releases the deep floor for a speech onset', () => {
    const g = deepGate({ lowShelfDb: 6 })
    silence(g, 30)
    for (let i = 30; i < 44; i++) { g.observeVad(.9, i); g.observeSmartNet(.9, i) }
    const input = constantBlock(2_000), output = new Float32Array(input.length)
    g.render(input, output, 12_000)
    // The classifier run starts its protected span at (33 - 3) * 480 - 512,
    // and the deep release finishes inside the 5 ms speech lead-in.
    const firstUnity = 13_888 - 12_000
    for (let i = firstUnity; i < input.length; i++) expect(output[i]).toBe(input[i])
  })

  it('attenuates lows below the shelf more than the high band', () => {
    const gateFor = (hz: number) => {
      const g = deepGate({ lowShelfDb: 6, lowShelfHz: 500 })
      for (let i = 0; i < 35; i++) g.observeVad(0, i)
      for (let i = 0; i < 100; i++) g.observeSmartNet(0, i)
      const input = new Float32Array(20_000)
      for (let i = 0; i < input.length; i++) input[i] = .02 * Math.sin(2 * Math.PI * hz * i / 48_000)
      const output = new Float32Array(input.length)
      g.render(input, output, 10_000)
      return { g, out: output.subarray(16_000) }
    }
    const low = gateFor(100), high = gateFor(4_000)
    expect(low.g.stats().shelfSamples).toBeGreaterThan(0)
    expect(rms(low.out)).toBeLessThan(rms(high.out) * .7)
  })

  it('keeps the deep stage off by default', () => {
    const g = new SmartNetPauseProtection(.5, false, true, true)
    silence(g, 30)
    const input = constantBlock(4_400), output = new Float32Array(input.length)
    g.render(input, output, 9_000)
    expect(g.stats().deepSamples).toBeUndefined()
    expect(output[output.length - 1]).toBeCloseTo(.02 * g.floor, 6)
  })
})
