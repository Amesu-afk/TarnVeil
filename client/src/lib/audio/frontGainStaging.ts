// Фронтальная нормализация уровня ДО нейрошумодава с обратным makeup после.
//
// Зачем: модель читает абсолютный уровень (`log1p(10·|X|)` без нормализации),
// а браузерный AGC в нейрорежимах выключен сознательно (он поднимал бы шум до
// модели). Тихий микрофон (−30…−40 дБFS) модель видит «чужим» входом: замер на
// бенч-фикстуре — паузы 62→46 дБ при −35 дБ, при −20 дБ уже почти норма. У
// конкурентов (DFN running normalization, AGC Krisp до NS) уровень подгоняется
// ДО модели. Мы делаем то же самое симметрично: поднять/опустить сигнал к
// целевому RMS речи на входе модели и вернуть исходный масштаб makeup-узлом
// сразу после неё — SLA и уровень для post-leveler не меняются, SNR сохраняется
// (makeup = 1/gain тем же ходом).

// Целевой RMS речи на входе модели (≈ −26 дБFS). Замер на бенч-фикстуре
// (активный RMS речи 0.080): staging к 0.03–0.06 полностью восстанавливал
// подавление на −20/−35 дБ и был нейтрален на нормальном уровне; 0.10 уже
// чуть ухудшал верность речи. Взята середина 0.05.
export const FRONT_STAGING_TARGET_RMS = 0.05
// Диапазон усиления: ±12…24 дБ. Нижняя граница режет только очень громкий
// вход; верхняя — тихие микрофоны (при речи −41 дБFS нужно ~×35, потолок ×16
// даёт большую часть восстановления без разгона шумовой полы до клиппинга).
export const FRONT_STAGING_MIN_GAIN = 0.125
export const FRONT_STAGING_MAX_GAIN = 16
// Оценка уровня речи: атака быстрая (речь пришла — оценка на ней за ~250 мс),
// спад медленный (3 с), чтобы паузы между словами не дёргали усиление, а
// тишина/мьют оценку не обрушивали (ниже четверти оценки — hold).
const ATTACK_TAU_MS = 250
const RELEASE_TAU_MS = 3000
const HOLD_FRACTION = 0.25

export interface FrontGainStagingState {
  estimate: number | null
  gain: number
}

export function createFrontGainStagingState(): FrontGainStagingState {
  return { estimate: null, gain: 1 }
}

export function updateFrontGainStaging(
  state: FrontGainStagingState,
  levelRms: number,
  now: number,
  previousAt: number,
): number {
  const elapsed = Number.isFinite(previousAt)
    ? Math.max(1, Math.min(250, now - previousAt))
    : 25
  if (!Number.isFinite(levelRms) || levelRms < 0) return state.gain
  if (state.estimate === null) {
    state.estimate = Math.max(levelRms, 1e-5)
  } else if (levelRms > state.estimate) {
    state.estimate += (levelRms - state.estimate) * (1 - Math.exp(-elapsed / ATTACK_TAU_MS))
  } else if (levelRms > state.estimate * HOLD_FRACTION) {
    state.estimate += (levelRms - state.estimate) * (1 - Math.exp(-elapsed / RELEASE_TAU_MS))
  }
  const desired = Math.max(
    FRONT_STAGING_MIN_GAIN,
    Math.min(FRONT_STAGING_MAX_GAIN, FRONT_STAGING_TARGET_RMS / Math.max(1e-4, state.estimate)),
  )
  // Усиление само по себе сглаживаем медленнее оценки (500 мс): вход модели не
  // должен «дышать» на слогах, makeup идёт тем же значением — произведение
  // вход×выход остаётся единицей в каждый момент времени с точностью до
  // сглаживания узлов (одинаковая постоянная setTargetAtTime ниже).
  state.gain += (desired - state.gain) * (1 - Math.exp(-elapsed / 500))
  return state.gain
}

export interface FrontGainStaging {
  inputNode: GainNode
  outputNode: GainNode
  update(levelRms: number, now: number): void
  disconnect(): void
}

export function createFrontGainStaging(ctx: BaseAudioContext): FrontGainStaging {
  const inputNode = ctx.createGain()
  const outputNode = ctx.createGain()
  inputNode.gain.value = 1
  outputNode.gain.value = 1
  const state = createFrontGainStagingState()
  let lastAt = Number.NaN
  return {
    inputNode,
    outputNode,
    update(levelRms, now) {
      const gain = updateFrontGainStaging(state, levelRms, now, lastAt)
      lastAt = now
      try {
        inputNode.gain.setTargetAtTime(gain, ctx.currentTime, 0.12)
        outputNode.gain.setTargetAtTime(1 / gain, ctx.currentTime, 0.12)
      } catch {
        inputNode.gain.value = gain
        outputNode.gain.value = 1 / gain
      }
    },
    disconnect() {
      inputNode.disconnect()
      outputNode.disconnect()
    },
  }
}
