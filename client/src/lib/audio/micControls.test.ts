import { describe, expect, it } from 'vitest'
import { externalMicProcessingHint, micModeOptions, micToggles, noiseSuppressionHint, speakerAecHint, NOISE_MODES } from './micControls'
import type { AudioProcessingOptions } from './audioTuning'

// Настройки звука живут на двух экранах — в профиле и в звонке — и однажды уже
// разошлись. Здесь проверяется ровно тот общий источник, из которого оба их берут.

const base: AudioProcessingOptions = {
  echoCancellation: true,
  noiseSuppression: 'browser',
  autoGainControl: false,
  ownVoiceOnly: true,
  clickSuppression: false,
}

const titles = (ap: AudioProcessingOptions, androidAudioPath = false, denoiserStatus?: boolean | null) =>
  micToggles(ap, { androidAudioPath, clickStatus: null, denoiserStatus }).map((t) => t.title)

describe('micControls — общий набор настроек микрофона', () => {
  it('обычный тракт даёт все четыре тумблера', () => {
    expect(titles(base)).toEqual([
      'Приглушать дальние голоса (экспериментально)',
      'Подавление щелчков',
      'Эхоподавление',
      'Автоусиление громкости',
    ])
  })

  it('«Умное» ведёт гейт и щелчки само — отдельных тумблеров нет', () => {
    expect(titles({ ...base, noiseSuppression: 'smartnet' })).toEqual(['Эхоподавление', 'Автоусиление громкости'])
    // Статус «модель работает» — тумблеры тоже скрыты.
    expect(titles({ ...base, noiseSuppression: 'smartnet' }, false)).toEqual(['Эхоподавление', 'Автоусиление громкости'])
  })

  it('упавшая модель возвращает тумблеры: фильтры слушают их во fallback', () => {
    const failed = titles({ ...base, noiseSuppression: 'smartnet' }, false, false)
    expect(failed).toEqual([
      'Приглушать дальние голоса (экспериментально)',
      'Подавление щелчков',
      'Эхоподавление',
      'Автоусиление громкости',
    ])
    // checked щелчков во fallback — это тумблер, а не состояние модели.
    const toggles = micToggles(
      { ...base, noiseSuppression: 'smartnet', clickSuppression: true },
      { androidAudioPath: false, clickStatus: true, denoiserStatus: false },
    )
    expect(toggles.find((t) => t.key === 'clickSuppression')?.checked).toBe(true)
  })

  it('«Сильное» тумблеры сохраняет', () => {
    expect(titles({ ...base, noiseSuppression: 'deep' })).toHaveLength(4)
  })

  it('на мобильном тракте остаются только системные, и те не нажимаются', () => {
    const toggles = micToggles(base, { androidAudioPath: true, clickStatus: null })
    expect(toggles.map((t) => t.title)).toEqual(['Эхоподавление', 'Автоусиление громкости'])
    expect(toggles.every((t) => t.disabled)).toBe(true)
  })

  it('значения тумблеров берутся из настроек', () => {
    const toggles = micToggles(base, { androidAudioPath: false, clickStatus: null })
    expect(toggles.find((t) => t.key === 'ownVoiceOnly')?.checked).toBe(true)
    expect(toggles.find((t) => t.key === 'autoGainControl')?.checked).toBe(false)
  })

  it.each([true, false])('does not offer the retired beta toggle even with a saved preference: %s', smartnetPreview => {
    const saved = { ...base, noiseSuppression: 'smartnet' as const, smartnetPreview }
    expect(titles(saved)).toEqual(['Эхоподавление', 'Автоусиление громкости'])
  })

  it('подпись подавителя щелчков говорит о замеренном состоянии', () => {
    const hint = (status: boolean | null) =>
      micToggles(base, { androidAudioPath: false, clickStatus: status }).find((t) => t.key === 'clickSuppression')?.sub
    expect(hint(false)).toContain('Не запустился')
    expect(hint(true)).toContain('Работает')
    expect(hint(null)).toContain('проверку микрофона')
  })

  it('подпись шумодава молчит, пока нейросеть не подвела', () => {
    expect(noiseSuppressionHint('browser', false, false)).toBe('')
    expect(noiseSuppressionHint('smartnet', null, false)).toBe('')
    expect(noiseSuppressionHint('smartnet', false, false)).toContain('Не удалось включить')
    expect(noiseSuppressionHint('smartnet', false, true)).toContain('управляются системой')
  })

  it('подсказка о внешней обработке микрофона: виртуальные устройства с шумодавом', () => {
    expect(externalMicProcessingHint('Logitech G Pro X')).toContain('Blue Voice')
    expect(externalMicProcessingHint('NVIDIA Broadcast')).toContain('физическое устройство')
    expect(externalMicProcessingHint('THX Spatial Audio Lift')).not.toBe('')
    expect(externalMicProcessingHint('HyperX Cloud III')).toBe('')
    expect(externalMicProcessingHint(undefined)).toBe('')
    expect(externalMicProcessingHint(null)).toBe('')
  })

  it('подсказка AEC: выбран не системный динамик при включённом эхоустранении', () => {
    expect(speakerAecHint('Logitech G432', 'Realtek Speakers', true)).toContain('эхоустранение может не видеть')
    expect(speakerAecHint('Realtek Speakers', 'Realtek Speakers', true)).toBe('')
    expect(speakerAecHint('Logitech G432', 'Realtek Speakers', false)).toBe('')
    expect(speakerAecHint(undefined, 'Realtek Speakers', true)).toBe('')
    expect(speakerAecHint('Logitech G432', undefined, true)).toBe('')
  })

  it('режим микрофона: по кнопке — только там, где есть клавиатура', () => {
    expect(micModeOptions(false).map((m) => m.value)).toEqual(['voice', 'ptt'])
    expect(micModeOptions(true).map((m) => m.label)).toEqual(['Открытый микрофон'])
  })

  it('режимы шумодава идут по возрастанию силы', () => {
    expect(NOISE_MODES.map((m) => m.value)).toEqual(['off', 'browser', 'smartnet', 'deep'])
  })
})
