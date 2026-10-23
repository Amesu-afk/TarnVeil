import { describe, expect, it, vi } from 'vitest'
import { createComfortNoise, createComfortNoiseGateState, updateComfortNoiseGate } from './comfortNoise'

describe('комфортный шум только в паузах', () => {
  it('не подмешивается при запуске и во время речи', () => {
    const state = createComfortNoiseGateState(1_000)
    expect(updateComfortNoiseGate(state, 0, 1_100)).toBe(false)
    expect(updateComfortNoiseGate(state, 0.05, 1_200)).toBe(false)
  })

  it.each([0.015, 0.001, 0.0001])('закрывается на речи с уровнем RMS %s', level => {
    const state = createComfortNoiseGateState(0)
    expect(updateComfortNoiseGate(state, 0, 300)).toBe(true)
    expect(updateComfortNoiseGate(state, level, 301)).toBe(false)
    expect(updateComfortNoiseGate(state, 0, 450)).toBe(false)
    expect(updateComfortNoiseGate(state, 0, 522)).toBe(true)
  })

  it('возвращается только после речевого хвоста', () => {
    const state = createComfortNoiseGateState(0)
    updateComfortNoiseGate(state, 0.05, 100)
    expect(updateComfortNoiseGate(state, 0, 300)).toBe(false)
    expect(updateComfortNoiseGate(state, 0, 321)).toBe(true)
  })

  it('новая речь сразу закрывает уже открытый шум', () => {
    const state = createComfortNoiseGateState(0)
    expect(updateComfortNoiseGate(state, 0, 300)).toBe(true)
    expect(updateComfortNoiseGate(state, 0.04, 301)).toBe(false)
  })

  it('lowers only the generated SmartNet floor while keeping quiet-signal closure and timing', () => {
    const makeGraph = () => {
      const target = vi.fn()
      const gain = { gain: { value: 0, setTargetAtTime: target }, connect: vi.fn(), disconnect: vi.fn() }
      const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() }
      const ctx = { sampleRate: 48000, currentTime: 1,
        createBuffer: () => ({ getChannelData: () => new Float32Array(48000) }),
        createGain: () => gain, createBufferSource: () => source } as unknown as BaseAudioContext
      return { ctx, source, gain, target }
    }
    const destination = {} as AudioNode
    const balanced = makeGraph(), smart = makeGraph()
    const a = createComfortNoise(balanced.ctx, destination)
    const b = createComfortNoise(smart.ctx, destination, 'smartnet')
    expect(a).not.toBeNull(); expect(b).not.toBeNull()
    const now = performance.now() + 1_000
    a!.update(0, now); b!.update(0, now)
    const oldFloor = balanced.target.mock.calls[0][0] as number
    const newFloor = smart.target.mock.calls[0][0] as number
    expect(20 * Math.log10(newFloor / oldFloor)).toBeCloseTo(-12, 10)
    expect(balanced.target.mock.calls[0].slice(1)).toEqual(smart.target.mock.calls[0].slice(1))
    expect(smart.source.connect).toHaveBeenCalledWith(smart.gain)
    expect(smart.gain.connect).toHaveBeenCalledWith(destination)
    // A quiet signal closes both floors with the original10ms ramp.
    a!.update(.0001, now + 1); b!.update(.0001, now + 1)
    expect(balanced.target).toHaveBeenLastCalledWith(0, 1, .01)
    expect(smart.target).toHaveBeenLastCalledWith(0, 1, .01)
    a!.stop(); b!.stop()
    expect(smart.source.stop).toHaveBeenCalledOnce()
    expect(smart.source.disconnect).toHaveBeenCalledOnce()
    expect(smart.gain.disconnect).toHaveBeenCalledOnce()
  })
})
