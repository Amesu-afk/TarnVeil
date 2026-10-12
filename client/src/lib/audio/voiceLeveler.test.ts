import { describe, expect, it } from 'vitest'
import { createVoiceLevelerState, updateVoiceLeveler } from './voiceLeveler'

describe('post-denoise voice leveler', () => {
  it('плавно поднимает тихую речь и не превышает безопасный предел', () => {
    const state = createVoiceLevelerState()
    for (let i = 0; i < 100; i++) updateVoiceLeveler(state, 0.03 * state.gain, 100, i * 25)
    expect(state.gain).toBeGreaterThan(1.3)
    expect(state.gain).toBeLessThanOrEqual(1.45)
  })

  it('быстрее ослабляет слишком громкую речь', () => {
    const state = createVoiceLevelerState()
    const first = updateVoiceLeveler(state, 0.3, 100, 0)
    const second = updateVoiceLeveler(state, 0.3, 100, 25)
    expect(first).toBeLessThan(0.92)
    expect(second).toBeLessThan(first)
  })

  it('не поднимает тишину и медленно возвращается к единице после речи', () => {
    const state = createVoiceLevelerState()
    for (let i = 0; i < 30; i++) updateVoiceLeveler(state, 0.03, 100, i * 25)
    const raised = state.gain
    updateVoiceLeveler(state, 0, 100, 1_000)
    expect(state.gain).toBe(raised)
    updateVoiceLeveler(state, 0, 100, 3_000)
    expect(state.gain).toBeLessThan(raised)
    expect(state.gain).toBeGreaterThan(1)
  })

  it('учитывает ручное усиление, не компенсируя выбор пользователя', () => {
    const normal = createVoiceLevelerState()
    const boosted = createVoiceLevelerState()
    updateVoiceLeveler(normal, 0.05, 100, 0)
    updateVoiceLeveler(boosted, 0.075, 150, 0)
    expect(boosted.gain).toBeCloseTo(normal.gain, 6)
  })

  it('observes the same quiet speech at 50/100/150% manual gain', () => {
    const states = [50, 100, 150].map(manual => {
      const state = createVoiceLevelerState()
      for (let i = 0; i < 40; i++) updateVoiceLeveler(state, .035 * state.gain * manual / 100, manual, i * 25, .035)
      return state
    })
    expect(states[0].gain).toBeGreaterThan(1.4)
    expect(states[0].gain).toBeCloseTo(states[1].gain, 8)
    expect(states[2].gain).toBeCloseTo(states[1].gain, 8)
  })

  it('uses the pre-limiter observation rather than a clamped output', () => {
    const state = createVoiceLevelerState()
    updateVoiceLeveler(state, .1, 200, 0, .3)
    expect(state.gain).toBeLessThan(1)
  })

  it('в сильном режиме не поднимает остаточный фон выше безопасного уровня', () => {
    const state = createVoiceLevelerState('strong')
    for (let i = 0; i < 100; i++) updateVoiceLeveler(state, 0.02, 100, i * 25)
    expect(state.gain).toBeGreaterThan(1)
    expect(state.gain).toBeLessThanOrEqual(1.2)
  })
})
