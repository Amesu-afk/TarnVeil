// Мягкое выравнивание громкости ПОСЛЕ нейросетевого шумодава. Браузерный AGC перед
// моделью поднимает вместе с голосом фон; этот leveler видит уже очищенный сигнал и
// меняет уровень только по уверенным речевым кадрам, не «накачивая» тишину.

export type VoiceLevelerProfile = 'balanced' | 'strong'

const LEVELER_PROFILES = {
  balanced: { targetRms: 0.09, speechObserveRms: 0.025, minGain: 0.72, maxGain: 1.45 },
  // После DeepFilterNet не поднимаем остаточный фон так же смело, как в balanced
  // (он работает после SmartNet и в необработанном тракте). Тихую речь замечаем
  // раньше, но усиление ограничиваем +1,6 дБ.
  strong: { targetRms: 0.075, speechObserveRms: 0.015, minGain: 0.70, maxGain: 1.20 },
} as const
const RETURN_TO_UNITY_AFTER_MS = 1_500
const REDUCE_STEP = 0.35
const RAISE_STEP = 0.08
const IDLE_STEP = 0.02

export interface VoiceLevelerState {
  gain: number
  lastSpeechAt: number
  lastUpdateAt: number
  profile: VoiceLevelerProfile
}

export interface VoiceLeveler {
  node: GainNode
  update(outputRms: number, manualGainPercent: number, now: number, preGainRms?: number): void
  disconnect(): void
}

export function createVoiceLevelerState(profile: VoiceLevelerProfile = 'balanced'): VoiceLevelerState {
  return { gain: 1, lastSpeechAt: Number.NEGATIVE_INFINITY, lastUpdateAt: Number.NaN, profile }
}

export function updateVoiceLeveler(
  state: VoiceLevelerState,
  outputRms: number,
  manualGainPercent: number,
  now: number,
  preGainRms?: number,
): number {
  const elapsed = Number.isFinite(state.lastUpdateAt)
    ? Math.max(1, Math.min(250, now - state.lastUpdateAt))
    : 25
  state.lastUpdateAt = now
  const scaledStep = (per25ms: number) => 1 - Math.pow(1 - per25ms, elapsed / 25)
  const profile = LEVELER_PROFILES[state.profile]
  const manualScale = Math.max(0.01, manualGainPercent / 100)
  // Prefer an observation before this leveler, manual gain and the limiter.
  // Older callers can still supply the output level with gain compensation.
  const inputRms = preGainRms ?? outputRms / Math.max(0.01, state.gain * manualScale)
  if (inputRms >= profile.speechObserveRms) {
    state.lastSpeechAt = now
    // Ручную громкость не включаем в цель автоусиления: пользовательская
    // настройка должна сохраняться при любом уровне речи.
    const desired = Math.max(
      profile.minGain,
      Math.min(profile.maxGain, profile.targetRms / Math.max(0.001, inputRms)),
    )
    const step = scaledStep(desired < state.gain ? REDUCE_STEP : RAISE_STEP)
    state.gain += (desired - state.gain) * step
  } else if (now - state.lastSpeechAt >= RETURN_TO_UNITY_AFTER_MS) {
    state.gain += (1 - state.gain) * scaledStep(IDLE_STEP)
  }
  return state.gain
}

export function createVoiceLeveler(
  ctx: BaseAudioContext,
  profile: VoiceLevelerProfile = 'balanced',
): VoiceLeveler {
  const node = ctx.createGain()
  const state = createVoiceLevelerState(profile)
  node.gain.value = state.gain

  return {
    node,
    update(outputRms, manualGainPercent, now, preGainRms) {
      const gain = updateVoiceLeveler(state, outputRms, manualGainPercent, now, preGainRms)
      try {
        node.gain.setTargetAtTime(gain, ctx.currentTime, 0.03)
      } catch {
        node.gain.value = gain
      }
    },
    disconnect() {
      node.disconnect()
    },
  }
}
