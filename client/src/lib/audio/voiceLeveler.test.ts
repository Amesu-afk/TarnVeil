import { describe, expect, it } from 'vitest'
import { createVoiceLevelerState, updateVoiceLeveler } from './voiceLeveler'

describe('post-denoise voice leveler', () => {
  it('плавно поднимает тихую речь и не превышает безопасный предел', () => {
    const state = createVoiceLevelerState()
    for (let i = 0; i < 100; i++) updateVoiceLeveler(state, 0.03, 100, i * 25)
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

  it('в сильном режиме не поднимает остаточный фон выше безопасного уровня', () => {
    const state = createVoiceLevelerState('strong')
    for (let i = 0; i < 100; i++) updateVoiceLeveler(state, 0.02, 100, i * 25)
    expect(state.gain).toBeGreaterThan(1)
    expect(state.gain).toBeLessThanOrEqual(1.2)
  })
})
