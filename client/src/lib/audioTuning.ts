// Чистые помощники медиа-транспорта: ограничения захвата и статистика для детектора
// акустической заводки. Вынесены из tarnMediaTransport, потому что это единственная
// его часть, которую можно проверить без WebRTC и живого звонка.

export interface AudioProcessingOptions {
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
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

export function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) if (!b.has(item)) return false
  return true
}
