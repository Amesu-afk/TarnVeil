// Чистые помощники медиа-транспорта: ограничения захвата и статистика для детектора
// акустической заводки. Вынесены из tarnMediaTransport, потому что это единственная
// его часть, которую можно проверить без WebRTC и живого звонка.

// Шумоподавление — ровно ОДИН режим, а не набор независимых флагов. Браузерный шумодав
// (WebRTC APM на захвате) перед нейросетевым отдал бы модели уже перекроенный спектр, а
// та обучена на сыром шуме: на выходе металлический призвук и съеденные хвосты слов,
// плюс лишний процессор. Поэтому нейросетевые режимы ЗАМЕНЯЮТ браузерный.
//
//   'neural' — GTCRN (ICASSP 2024): 48 тыс. параметров, считает комплексную маску по
//              спектру, поэтому берёт и щелчки под речью. Модель работает на 16 кГц, но
//              полоса не теряется: всё выше 8 кГц идёт мимо неё вторым путём и
//              приглушается заодно с её верхним краем (см. HighBandPath в gtcrnDsp.ts).
//              До 2026-07-31 здесь был RNNoise (полосовые множители, 22 полосы); он
//              не мог снять щелчок под речью — в этот момент полосы открыты под голос, —
//              и уступал по DNSMOS при вдвое большей модели, поэтому убран целиком.
//              Плата за GTCRN — задержка: onnxruntime не запускается в AudioWorklet,
//              инференс живёт в Worker. Подробности — в gtcrnWorker.ts.
//   'deep'   — DeepFilterNet 3: фильтрация по бинам, вытягивает нестационарный шум,
//              но 24 МБ ассетов и задержка около 40 мс.
//
// Оба требуют прогона звука через Web Audio (см. micGraphNeeded).
export type NoiseSuppressionMode = 'off' | 'browser' | 'neural' | 'deep'

// Режимы, которые считает нейросеть внутри приложения, а не браузер на захвате.
export function isNeuralMode(mode: NoiseSuppressionMode): boolean {
  return mode === 'neural' || mode === 'deep'
}

export interface AudioProcessingOptions {
  echoCancellation: boolean
  noiseSuppression: NoiseSuppressionMode
  autoGainControl: boolean
  // Приглушать всё, что звучит не у самого микрофона (см. ownVoiceGate.ts). Не режим
  // шумодава, а отдельный признак: шумодав отличает речь от шума, а этот гейт — свою
  // речь от чужой, и включаются они независимо.
  ownVoiceOnly: boolean
  // Подавитель щелчков (см. clickSuppression.ts): отдельный тумблер, потому что бьёт по
  // одному классу звуков и работает поверх любого режима шумоподавления.
  clickSuppression: boolean
}

// Android keeps the microphone on the direct WebRTC path. Its voice processing
// is therefore a platform policy rather than three optional effects: disabling
// any of them commonly reintroduces speaker echo or unstable input levels.
export function androidAudioProcessing(): AudioProcessingOptions {
  return {
    echoCancellation: true,
    noiseSuppression: 'browser',
    autoGainControl: true,
    // Гейт и подавитель щелчков живут в графе Web Audio, а на Android микрофон идёт
    // мимо него.
    ownVoiceOnly: false,
    clickSuppression: false,
  }
}

export function hasActiveVoiceSession(voiceChannelId: string | null, personalCallStatus: string | null): boolean {
  return voiceChannelId !== null || personalCallStatus !== null
}

export const MAX_USER_VOLUME = 1

export function clampUserVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(MAX_USER_VOLUME, volume)) : 1
}

// Лимитер нужен ТОЛЬКО когда мы сами задираем вход: он страхует Opus от клиппинга на
// 150–200%. При 100% и ниже он вреден — это компрессор на весь диапазон с отпусканием
// 120 мс, и один удар по клавише, пробивший порог, придавливает вместе с собой ГОЛОС на
// добрую десятую секунды. Со стороны это слышно как «стукнул по клавише — голос провалился».
export function voiceLimiterNeeded(micGain: number): boolean {
  return micGain > 100
}

export function configureVoiceLimiter(limiter: DynamicsCompressorNode): DynamicsCompressorNode {
  limiter.threshold.value = -3
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  limiter.release.value = 0.12
  return limiter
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

// Просить ли браузерный шумодав на захвате. В нейросетевых режимах — нет, чистит модель.
// Но neuralActive здесь не «включено в настройках», а «нейросеть реально поднялась»:
// если wasm не завёлся или не докачались ассеты, возвращаем браузерный, потому что
// остаться совсем без шумоподавления хуже, чем без «умного».
export function browserNoiseSuppression(mode: NoiseSuppressionMode, neuralActive: boolean): boolean {
  if (mode === 'off') return false
  return !isNeuralMode(mode) || !neuralActive
}

// DeepFilterNet сглаживает короткий фронт клика, и transient-детектор после модели
// начинает его пропускать. Только для реально поднятого deep-тракта ставим детектор
// первым; GTCRN сохраняет фронт лучше и выигрывает от детектора на очищенном фоне.
export function clickSuppressorRunsBeforeDenoiser(
  mode: NoiseSuppressionMode,
  denoiserActive: boolean,
  clickSuppressorActive: boolean,
): boolean {
  return mode === 'deep' && denoiserActive && clickSuppressorActive
}

// forceVoiceProcessing включает эходав/шумодав/АРУ поверх пользовательских настроек:
// на телефоне отключённая обработка означает эхо для собеседника, а не «чистый звук».
export function mediaConstraints(
  deviceId: string | undefined,
  processing: AudioProcessingOptions,
  forceVoiceProcessing = false,
  neuralActive = false,
): MediaTrackConstraints {
  const neuralProcessing = neuralActive && isNeuralMode(processing.noiseSuppression)
  return {
    echoCancellation: forceVoiceProcessing || processing.echoCancellation,
    noiseSuppression: forceVoiceProcessing || browserNoiseSuppression(processing.noiseSuppression, neuralActive),
    // Browser AGC стоит до Web Audio и поднимает комнатный шум до GTCRN/DFN. Для
    // работающей нейросети пользовательский флаг реализует наш post-denoise leveler;
    // при fallback AGC снова включится вместе с браузерным шумоподавлением.
    autoGainControl: forceVoiceProcessing || (processing.autoGainControl && !neuralProcessing),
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
export const SPEAKING_HOLD_MS = 480

export interface AudioEnergySnapshot {
  energy: number
  duration: number
}

// Some browsers expose audioLevel directly, while Android WebView commonly
// exposes only cumulative energy counters. Convert either shape to the same
// normalized RMS value used by the Web Audio analysers.
export function audioLevelFromStats(
  audioLevel: number | null,
  current: AudioEnergySnapshot,
  previous: AudioEnergySnapshot | null,
): number | null {
  if (audioLevel !== null && Number.isFinite(audioLevel)) {
    return Math.max(0, Math.min(1, audioLevel))
  }
  if (!previous) return null
  const energyDelta = current.energy - previous.energy
  const durationDelta = current.duration - previous.duration
  if (energyDelta <= 0 || durationDelta <= 0) return 0
  return Math.min(1, Math.sqrt(energyDelta / durationDelta))
}

// Speech naturally drops below the RMS threshold between syllables. Keep the
// visual state alive briefly so the outline follows a phrase instead of
// flickering on individual audio frames.
export function speakingWithHold(
  detected: ReadonlySet<string>,
  activeUntil: Map<string, number>,
  now: number,
  holdMs = SPEAKING_HOLD_MS,
): Set<string> {
  for (const username of detected) activeUntil.set(username, now + holdMs)
  for (const [username, deadline] of activeUntil) {
    if (deadline <= now) activeUntil.delete(username)
  }
  return new Set(activeUntil.keys())
}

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
// neuralActive — снова «нейросеть реально поднялась», а не «выбрана в настройках»:
// не завёлся wasm — графу взяться неоткуда и незачем.
export function micGraphNeeded(
  androidAudioPath: boolean,
  micGain: number,
  mode: TransmitMode,
  vadThreshold: number,
  neuralActive = false,
  ownVoiceOnly = false,
  clickSuppression = false,
): boolean {
  if (androidAudioPath) return false
  return neuralActive
    || ownVoiceOnly
    || clickSuppression
    || micGain !== 100
    || (mode === 'vad' && vadThreshold > 0)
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
