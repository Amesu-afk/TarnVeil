// Чистые помощники медиа-транспорта: ограничения захвата и статистика для детектора
// акустической заводки. Вынесены из tarnMediaTransport, потому что это единственная
// его часть, которую можно проверить без WebRTC и живого звонка.

export interface AudioProcessingOptions {
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  // Нейросетевой шумодав RNNoise внутри приложения — сильнее браузерного, но требует
  // прогона звука через Web Audio (см. micGraphNeeded) и немного процессора.
  rnnoise: boolean
}

export function asError(value: unknown, fallback: string): Error {
  return value instanceof Error ? value : new Error(fallback)
}

// Разброс уровня внутри окна наблюдения. По нему детектор заводки отличает контур
// обратной связи (держится ровно у потолка) от речи (всегда колеблется).
// Вызывается только на заполненном окне — на пустом массиве вернёт NaN.
export function standardDeviation(values: number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length)
}

// forceVoiceProcessing включает эходав/шумодав/АРУ поверх пользовательских настроек:
// на телефоне отключённая обработка означает эхо для собеседника, а не «чистый звук».
export function mediaConstraints(
  deviceId: string | undefined,
  processing: AudioProcessingOptions,
  forceVoiceProcessing = false,
): MediaTrackConstraints {
  return {
    echoCancellation: forceVoiceProcessing || processing.echoCancellation,
    noiseSuppression: forceVoiceProcessing || processing.noiseSuppression,
    autoGainControl: forceVoiceProcessing || processing.autoGainControl,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {})
  }
}

export function cameraConstraints(deviceId?: string): MediaTrackConstraints {
  return {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 },
    ...(deviceId ? { deviceId: { exact: deviceId } } : {})
  }
}

// Порог «человек говорит» для обводки участника: нормализованный RMS. Один и тот же
// для чужих дорожек и для собственного микрофона — иначе своя обводка загоралась бы
// раньше или позже, чем её видят остальные.
export const SPEAKING_RMS = 0.035

// Показывать ли обводку САМОМУ говорящему. Недостаточно «уровень выше порога»: в mute
// или при закрытом гейте (рация не нажата, активация голосом не сработала) голос наружу
// не уходит, и обводка обманывала бы — человек думал бы, что его слышат.
export function selfIsSpeaking(level: number, muted: boolean, gateOpen: boolean): boolean {
  return !muted && gateOpen && level > SPEAKING_RMS
}

// Режим передачи микрофона: открытый, активация голосом, рация.
export type TransmitMode = 'open' | 'vad' | 'ptt'

// Нужен ли графу Web Audio (усиление + анализатор) — он ослабляет браузерные
// эхо-/шумоподавление, поэтому поднимается только ради усиления или РАБОТАЮЩЕЙ
// активации голосом. Порог 0 = активация выключена, платить качеством не за что.
export function micGraphNeeded(
  androidAudioPath: boolean,
  micGain: number,
  mode: TransmitMode,
  vadThreshold: number,
  rnnoise = false,
): boolean {
  if (androidAudioPath) return false
  return rnnoise || micGain !== 100 || (mode === 'vad' && vadThreshold > 0)
}

// Открыт ли передающий гейт. Отдельно проверяем нулевой порог: без графа нет
// анализатора, hangover никто не продлевает — и микрофон замолчал бы навсегда.
export function transmitGateOpen(
  mode: TransmitMode,
  pttHeld: boolean,
  vadThreshold: number,
  hangoverActive: boolean,
): boolean {
  if (mode === 'ptt') return pttHeld
  if (mode === 'vad' && vadThreshold > 0) return hangoverActive
  return true
}

export function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) if (!b.has(item)) return false
  return true
}
