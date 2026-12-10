import { describe, expect, it } from 'vitest'
import {
  FRONT_STAGING_MAX_GAIN,
  FRONT_STAGING_MIN_GAIN,
  FRONT_STAGING_TARGET_RMS,
  createFrontGainStagingState,
  updateFrontGainStaging,
} from './frontGainStaging'

function drive(state: ReturnType<typeof createFrontGainStagingState>, level: number, ms: number, from = 0) {
  let prev = Number.NaN
  for (let t = 0; t < ms; t += 25) {
    const at = from + t
    updateFrontGainStaging(state, level, at, prev)
    prev = at
  }
  return state.gain
}

describe('front gain staging', () => {
  it('поднимает тихий микрофон к целевому RMS', () => {
    const state = createFrontGainStagingState()
    const gain = drive(state, 0.008, 4000)
    expect(gain).toBeCloseTo(Math.min(FRONT_STAGING_MAX_GAIN, FRONT_STAGING_TARGET_RMS / 0.008), 1)
    expect(gain).toBeGreaterThan(4)
  })

  it('громкий вход опускает к тому же целевому уровню', () => {
    const state = createFrontGainStagingState()
    const gain = drive(state, 0.4, 4000)
    expect(gain).toBeCloseTo(FRONT_STAGING_MIN_GAIN, 2)
  })

  it('нормальный уровень речи почти не трогает', () => {
    const state = createFrontGainStagingState()
    const gain = drive(state, FRONT_STAGING_TARGET_RMS, 2000)
    expect(gain).toBeCloseTo(1, 1)
  })

  it('тишина и dropout не обрушивают оценку и не разгоняют усиление', () => {
    const state = createFrontGainStagingState()
    drive(state, 0.01, 3000)
    const settled = state.gain
    const afterSilence = drive(state, 0, 30_000, 100_000)
    expect(afterSilence).toBeCloseTo(settled, 1)
    expect(state.estimate).toBeGreaterThan(0.005)
  })

  it('makeup — точная инверсия усиления в каждый момент', () => {
    const state = createFrontGainStagingState()
    let prev = Number.NaN
    for (let t = 0; t < 4000; t += 25) {
      const level = t < 2000 ? 0.05 : 0.008
      const gain = updateFrontGainStaging(state, level, t, prev)
      prev = t
      expect(gain * (1 / gain)).toBeCloseTo(1, 12)
      expect(gain).toBeGreaterThanOrEqual(FRONT_STAGING_MIN_GAIN)
      expect(gain).toBeLessThanOrEqual(FRONT_STAGING_MAX_GAIN)
    }
  })

  it('не реагирует на нечисловой уровень', () => {
    const state = createFrontGainStagingState()
    expect(updateFrontGainStaging(state, Number.NaN, 0, Number.NaN)).toBe(1)
    expect(state.estimate).toBeNull()
  })
})
