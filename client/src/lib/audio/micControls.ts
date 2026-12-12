// Какие переключатели микрофона показывать и как их подписывать.
//
// Настройки звука живут на ДВУХ экранах: в профиле (SettingsModal) и в звонке
// (CallScreen). Они и разошлись: в звонке не было ни подавления щелчков, ни
// приглушения дальних голосов, ни режима микрофона с порогом и громкостью — то есть
// ровно того, что человек ищет посреди разговора («меня не слышно», «мышь щёлкает»).
// Разметка у экранов разная — модалка настроек и шторка поверх звонка выглядят
// по-разному не случайно, — но НАБОР настроек, их подписи и правила видимости теперь
// считаются здесь один раз, и разойтись им больше негде.

import {
  effectiveClickSuppression,
  hasIntegratedNoiseFeatures,
  isNeuralMode,
  type AudioProcessingOptions,
  type NoiseSuppressionMode,
} from './audioTuning'

// Лестница по силе: чем правее, тем чище звук и тем дороже он обходится.
export const NOISE_MODES: { value: NoiseSuppressionMode; label: string }[] = [
  { value: 'off', label: 'Выкл' },
  { value: 'browser', label: 'Обычное' },
  { value: 'smartnet', label: 'Умное' },
  { value: 'deep', label: 'Сильное' },
]

export type MicToggleKey = keyof Pick<
  AudioProcessingOptions,
  'ownVoiceOnly' | 'clickSuppression' | 'echoCancellation' | 'autoGainControl'
>

export interface MicToggle {
  key: MicToggleKey
  title: string
  sub: string
  checked: boolean
  disabled: boolean
}

// Состояние фильтра, которое удалось замерить: в звонке его даёт сам звонок, в
// настройках — проверка микрофона. null — не замеряли.
export type FilterStatus = boolean | null

export function clickSuppressionHint(mode: NoiseSuppressionMode, status: FilterStatus): string {
  const effect =
    mode === 'deep'
      ? 'В «Сильном» используется максимальный профиль перед нейросетью.'
      : 'Приглушает стук клавиш и клики мыши; без нейросети профиль бережнее относится к речи.'
  if (status === false) return `Не запустился на этом устройстве — сейчас щелчки не обрабатываются. ${effect}`
  if (status === true) return `Работает. ${effect}`
  return `${effect} Запустите проверку микрофона, чтобы увидеть фактическое состояние фильтра.`
}

// Подпись под выбором режима: не описание режимов (кнопки говорят сами за себя), а
// единственное, чего не видно больше нигде — что нейросеть не поднялась.
export function noiseSuppressionHint(
  mode: NoiseSuppressionMode,
  status: FilterStatus,
  androidAudioPath: boolean,
): string {
  if (androidAudioPath) {
    return 'На мобильном устройстве шумодав, эходав и автоусиление управляются системой и всегда включены для защиты разговора от эха'
  }
  if (!isNeuralMode(mode)) return ''
  return status === false ? 'Не удалось включить на этом устройстве — работает обычное шумоподавление' : ''
}

// Внешняя обработка ДО приложения: виртуальные/«улучшайзерные» микрофоны
// (G HUB Blue Voice, NVIDIA Broadcast, THX, SteelSeries Sonar, Voicemeeter)
// чистят звук раньше нашей нейросети — второй получает уже перекроенный
// сигнал, а браузерные ограничения это не отключают: обработка в драйвере.
// Веб-приложение переупорядочить цепочку не может, но может честно сказать,
// какое устройство выбрать, чтобы первым работал наш шумодав.
const EXTERNAL_PROCESSING_DEVICE =
  /g\s*hub|blue\s*voice|nvidia\s*broadcast|rtx\s*voice|thx\s*spatial|steelseries|sonar|voicemeeter|virtual\s*cable/i
const LOGITECH_DEVICE = /\blogi(tech)?\b/i

export function externalMicProcessingHint(deviceLabel: string | null | undefined): string {
  if (!deviceLabel) return ''
  // Виртуальный стек гарантированно обрабатывает звук до приложения.
  if (EXTERNAL_PROCESSING_DEVICE.test(deviceLabel)) {
    return `«${deviceLabel}» обрабатывает звук до приложения (свой шумодав или улучшения). Чтобы первым работал наш шумодав, выберите физическое устройство микрофона выше`
  }
  // Физический Logitech: Blue Voice в G HUB — опция, не гарантия; говорим
  // проверить его, а не утверждаем обработку.
  if (LOGITECH_DEVICE.test(deviceLabel)) {
    return 'Если в G HUB включён Blue Voice, он обрабатывает звук до приложения. Выключите Blue Voice, чтобы первым работал наш шумодав'
  }
  return ''
}

// Браузерный AEC режет эхо по опорному сигналу того устройства вывода,
// которое система считает дефолтным. Если в приложении явно выбран ДРУГОЙ
// динамик, рендер идёт туда, а опорный сигнал смотрит не туда — эхо
// (утечка из наушников в микрофон собеседника) проходит почти без реза.
// Веб-приложение опорный сигнал не переупорядочинит; честно предупреждаем.
export function speakerAecHint(
  selectedSpeakerLabel: string | null | undefined,
  defaultSpeakerLabel: string | null | undefined,
  echoCancellation: boolean,
): string {
  if (!echoCancellation || !selectedSpeakerLabel || !defaultSpeakerLabel) return ''
  if (selectedSpeakerLabel === defaultSpeakerLabel) return ''
  return `Выбран динамик «${selectedSpeakerLabel}», а системный по умолчанию — «${defaultSpeakerLabel}»: эхоустранение может не видеть этот рендер и пропускать эхо. Выберите системное устройство или сделайте его дефолтным в Windows`
}

export function micToggles(
  ap: AudioProcessingOptions,
  {
    androidAudioPath,
    clickStatus,
    denoiserStatus,
  }: {
    androidAudioPath: boolean
    clickStatus: FilterStatus
    // Статус нейросети: false — «режим выбран, но модель не поднялась». В этом
    // состоянии effective* возвращают тумблер, и показывать его надо — иначе
    // фильтр работает (или молча не работает) без единого средства управления.
    denoiserStatus?: FilterStatus
  },
): MicToggle[] {
  const toggles: MicToggle[] = []
  // Гейт дальних голосов и подавитель щелчков живут в графе Web Audio, мимо которого
  // идёт мобильный микрофон, а «Умное» ведёт оба само — пока модель действительно работает.
  const modelOwnsFilters = hasIntegratedNoiseFeatures(ap.noiseSuppression) && denoiserStatus !== false
  const separateFilters = !androidAudioPath && !modelOwnsFilters
  if (separateFilters) {
    toggles.push({
      key: 'ownVoiceOnly',
      title: 'Приглушать дальние голоса (экспериментально)',
      sub:
        'В паузах приглушает тихие и далёкие источники по уровню и спектру. Это не распознавание ' +
        'владельца голоса: близкий телевизор или человек рядом тоже может пройти',
      checked: ap.ownVoiceOnly,
      disabled: false,
    })
    toggles.push({
      key: 'clickSuppression',
      title: 'Подавление щелчков',
      sub: clickSuppressionHint(ap.noiseSuppression, clickStatus),
      checked: effectiveClickSuppression(ap.noiseSuppression, ap.clickSuppression, denoiserStatus !== false),
      disabled: false,
    })
  }
  // В нейрорежимах AEC/AGC не настраиваются вручную: AEC включён всегда,
  // браузерный AGC заменяет наш post-denoise leveler (см. mediaConstraints).
  if (!isNeuralMode(ap.noiseSuppression)) {
    toggles.push({
      key: 'echoCancellation',
      title: 'Эхоподавление',
      sub: 'Убирает эхо от динамиков, попавшее в микрофон',
      checked: ap.echoCancellation,
      disabled: androidAudioPath,
    })
    toggles.push({
      key: 'autoGainControl',
      title: 'Автоусиление громкости',
      sub: 'Выравнивает громкость, если говоришь тихо или громко',
      checked: ap.autoGainControl,
      disabled: androidAudioPath,
    })
  }
  return toggles
}

// «Открытый микрофон» вместо «Активации голосом» на мобильном тракте: VAD там не наш,
// а передачи по кнопке нет вовсе (см. настройки).
export function micModeOptions(androidAudioPath: boolean): { value: 'voice' | 'ptt'; label: string }[] {
  const voice = { value: 'voice' as const, label: androidAudioPath ? 'Открытый микрофон' : 'Активация голосом' }
  return androidAudioPath ? [voice] : [voice, { value: 'ptt' as const, label: 'По кнопке' }]
}

// Человеко-понятная подпись клавиши по KeyboardEvent.code для кнопки «по кнопке».
export function formatKeyLabel(code: string): string {
  if (!code) return '—'
  if (code === 'Space') return 'Пробел'
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Arrow')) return { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[code] ?? code
  const named: Record<string, string> = {
    ControlLeft: 'Ctrl', ControlRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift',
    AltLeft: 'Alt', AltRight: 'Alt', Backquote: '`', Enter: 'Enter', Tab: 'Tab',
  }
  return named[code] ?? code
}
