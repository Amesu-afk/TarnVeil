import { describe, expect, it } from 'vitest'
import { createComfortNoiseGateState, updateComfortNoiseGate } from './comfortNoise'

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
})
