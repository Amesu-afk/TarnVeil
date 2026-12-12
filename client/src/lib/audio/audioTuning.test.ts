import { describe, expect, it } from 'vitest'
import {
  mobileAudioProcessing,
  asError,
  audioLevelFromStats,
  browserNoiseSuppression,
  clickSuppressionProfile,
  clickSuppressorRunsBeforeDenoiser,
  cameraConstraints,
  clampUserVolume,
  maxUserVolume,
  remoteVolumeSettings,
  configureVoiceLimiter,
  effectiveClickSuppression,
  effectiveOwnVoiceGate,
  hasActiveVoiceSession,
  isNeuralMode,
  mediaConstraints,
  micGraphNeeded,
  sameSet,
  selfIsSpeaking,
  speakingWithHold,
  SPEAKING_HOLD_MS,
  SPEAKING_RMS,
  standardDeviation,
  transmitGateOpen,
  voiceLimiterNeeded,
  type AudioProcessingOptions,
} from './audioTuning'

const off: AudioProcessingOptions = {
  echoCancellation: false,
  noiseSuppression: 'off',
  autoGainControl: false,
  ownVoiceOnly: false,
  clickSuppression: false,
}

describe('платформенная политика звука', () => {
  it('на мобильном аудиотракте закрепляет эходав, шумодав и автоусиление', () => {
    expect(mobileAudioProcessing()).toEqual({
      echoCancellation: true,
      noiseSuppression: 'browser',
      autoGainControl: true,
      // Гейт «только мой голос» и подавитель щелчков живут в графе Web Audio, а он
      // на Android не поднимается.
      ownVoiceOnly: false,
      clickSuppression: false,
    })
  })

  it('включает разговорный режим и для звонка, и для любой голосовой комнаты', () => {
    expect(hasActiveVoiceSession(null, null)).toBe(false)
    expect(hasActiveVoiceSession('voice-room', null)).toBe(true)
    expect(hasActiveVoiceSession('spatial:server', null)).toBe(true)
    expect(hasActiveVoiceSession(null, 'outgoing')).toBe(true)
  })
})

describe('безопасное усиление', () => {
  it('поднимает собеседника вчетверо и не обещает этого там, где усилить нечем', () => {
    expect(clampUserVolume(-1)).toBe(0)
    expect(clampUserVolume(0.65)).toBe(0.65)
    expect(clampUserVolume(4)).toBe(4)
    expect(clampUserVolume(9)).toBe(4)
    expect(clampUserVolume(Number.NaN)).toBe(1)
    // Потолок вчетверо — это +12 дБ: вдвое по амплитуде даёт всего +6, а субъективная
    // громкость удваивается около +10. Столько можно давать потому, что усиление
    // идёт по голосу, а не по паузе, где живёт комфортный шум.
    expect(maxUserVolume(true)).toBe(4)
    // Выше единицы усиливает узел Web Audio; у HTMLMediaElement.volume потолок ровно
    // 1, поэтому на мобильном пути, где графа нет, потолок остаётся прежним.
    expect(maxUserVolume(false)).toBe(1)
  })

  it('никогда не даёт голосу идти двумя путями сразу', () => {
    // Усиление просят — играет узел, элемент замолкает. Иначе один голос пришёл бы
    // и через <audio>, и через граф, сложившись сам с собой с разной задержкой.
    const boosted = remoteVolumeSettings(1.8, true, false)
    expect(boosted.gain).toBe(1.8)
    expect(boosted.elementMuted).toBe(true)
    expect(boosted.elementVolume).toBe(0)

    // Не просят — играет элемент, узел молчит. Это прежнее поведение звонка.
    const plain = remoteVolumeSettings(0.4, false, false)
    expect(plain.elementVolume).toBeCloseTo(0.4, 10)
    expect(plain.elementMuted).toBe(false)
    expect(plain.gain).toBe(0)

    // Там, где усилить нечем, громкость упирается в единицу, а не пропадает.
    expect(remoteVolumeSettings(1.8, false, false).elementVolume).toBe(1)

    // Оглушение молчит по обоим путям сразу.
    expect(remoteVolumeSettings(1.8, true, true)).toEqual({
      elementVolume: 0, elementMuted: true, gain: 0,
    })
    expect(remoteVolumeSettings(0, false, false).elementMuted).toBe(true)
  })

  it('настраивает единый быстрый лимитер для звонка и теста микрофона', () => {
    const limiter = {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
    } as DynamicsCompressorNode

    expect(configureVoiceLimiter(limiter)).toBe(limiter)
    expect(limiter.threshold.value).toBe(-3)
    expect(limiter.knee.value).toBe(0)
    expect(limiter.ratio.value).toBe(20)
    expect(limiter.attack.value).toBe(0.003)
    expect(limiter.release.value).toBe(0.12)
  })
})


describe('standardDeviation как признак акустической заводки', () => {
  // Пороги детектора из tarnMediaTransport: окно 10 отсчётов, «залипло у потолка»
  // при уровне ≥ 0.85 и разбросе ≤ 0.03.
  const STEADINESS = 0.03
  const LEVEL = 0.85

  it('на ровном сигнале даёт ноль', () => {
    expect(standardDeviation([0.9, 0.9, 0.9, 0.9])).toBe(0)
  })

  it('признаёт заводкой почти ровный уровень у потолка', () => {
    const feedback = [0.95, 0.96, 0.95, 0.97, 0.96, 0.95, 0.96, 0.97, 0.96, 0.95]
    expect(Math.min(...feedback)).toBeGreaterThanOrEqual(LEVEL)
    expect(standardDeviation(feedback)).toBeLessThanOrEqual(STEADINESS)
  })

  // Речь всегда колеблется — по этому признаку громкий разговор не глушится как вой.
  it('не признаёт заводкой громкую речь', () => {
    const speech = [0.9, 0.35, 0.95, 0.2, 0.88, 0.4, 0.92, 0.15, 0.87, 0.5]
    expect(standardDeviation(speech)).toBeGreaterThan(STEADINESS)
  })

  // Одиночный выброс не должен выглядеть как ровный сигнал: именно поэтому берётся
  // СКО, а не размах пик-к-пику.
  it('реагирует на одиночный выброс внутри ровного окна', () => {
    const withSpike = [0.95, 0.95, 0.95, 0.95, 0.2, 0.95, 0.95, 0.95, 0.95, 0.95]
    expect(standardDeviation(withSpike)).toBeGreaterThan(STEADINESS)
  })

  it('считает разброс верно на известном примере', () => {
    // среднее 3, отклонения ±1 и ±2 → СКО = sqrt(10/5) ≈ 1.414
    expect(standardDeviation([1, 2, 3, 4, 5])).toBeCloseTo(Math.sqrt(2), 10)
  })
})

// Ключевое свойство после объединения шумодавов в один режим: браузерный и нейросетевой
// никогда не работают одновременно, но выключить оба «нечаянно» нельзя.
describe('выбор шумодава', () => {
  it('различает нейросетевые режимы и остальные', () => {
    expect(isNeuralMode('smartnet')).toBe(true)
    expect(isNeuralMode('deep')).toBe(true)
    expect(isNeuralMode('browser')).toBe(false)
    expect(isNeuralMode('off')).toBe(false)
  })

  it('в режиме «выкл» браузерный не просим никогда', () => {
    expect(browserNoiseSuppression('off', false)).toBe(false)
    expect(browserNoiseSuppression('off', true)).toBe(false)
  })

  it('в обычном режиме просим браузерный независимо от нейросети', () => {
    expect(browserNoiseSuppression('browser', false)).toBe(true)
    expect(browserNoiseSuppression('browser', true)).toBe(true)
  })

  // Ради этого всё и затевалось: два подавителя подряд давали металлический призвук.
  it('поднявшаяся нейросеть гасит браузерный — двойной обработки не будет', () => {
    expect(browserNoiseSuppression('smartnet', true)).toBe(false)
    expect(browserNoiseSuppression('deep', true)).toBe(false)
  })

  // Иначе неподнявшийся wasm (или недокачанные 24 МБ ассетов DFN3) оставил бы человека
  // вообще без шумоподавления.
  it('не поднявшаяся нейросеть откатывается на браузерный', () => {
    expect(browserNoiseSuppression('smartnet', false)).toBe(true)
    expect(browserNoiseSuppression('smartnet', false)).toBe(true)
    expect(browserNoiseSuppression('deep', false)).toBe(true)
  })
})

describe('mediaConstraints', () => {
  it.each(['off', 'browser', 'smartnet', 'deep'] as const)('сохраняет эхоподавление в режиме %s, включая fallback', noiseSuppression => {
    for (const neuralActive of [false, true]) {
      expect(mediaConstraints(undefined, { ...off, noiseSuppression, echoCancellation: true }, false, neuralActive).echoCancellation).toBe(true)
    }
  })
  it('передаёт пользовательские настройки обработки как есть', () => {
    const constraints = mediaConstraints(undefined, {
      echoCancellation: true,
      noiseSuppression: 'off',
      autoGainControl: true,
      ownVoiceOnly: false,
      clickSuppression: false,
    })
    expect(constraints.echoCancellation).toBe(true)
    expect(constraints.noiseSuppression).toBe(false)
    expect(constraints.autoGainControl).toBe(true)
  })

  it('нейрорежим включает AEC и AGC сам, игнорируя выключенные флаги', () => {
    const off: AudioProcessingOptions = {
      echoCancellation: false,
      noiseSuppression: 'smartnet',
      autoGainControl: false,
      ownVoiceOnly: false,
      clickSuppression: false,
    }
    // Нейросеть поднялась: AEC включён, браузерный AGC выключен (наш leveler).
    const neural = mediaConstraints(undefined, off, false, true)
    expect(neural.echoCancellation).toBe(true)
    expect(neural.autoGainControl).toBe(false)
    // Fallback без нейросети: AEC и браузерный AGC оба включены.
    const fallback = mediaConstraints(undefined, off, false, false)
    expect(fallback.echoCancellation).toBe(true)
    expect(fallback.autoGainControl).toBe(true)
  })

  it('при работающей нейросети не просит браузерное шумоподавление', () => {
    const processing: AudioProcessingOptions = {
      echoCancellation: true,
      noiseSuppression: 'smartnet',
      autoGainControl: true,
      ownVoiceOnly: false,
      clickSuppression: false,
    }
    const neural = mediaConstraints(undefined, processing, false, true)
    const fallback = mediaConstraints(undefined, processing, false, false)
    expect(neural.noiseSuppression).toBe(false)
    expect(neural.autoGainControl).toBe(false)
    expect(fallback.noiseSuppression).toBe(true)
    expect(fallback.autoGainControl).toBe(true)
  })

  // Ключевое для телефона: выключенная пользователем обработка означает эхо у
  // собеседника, поэтому на этом пути её включают принудительно.
  it('принудительный режим перекрывает все выключенные настройки', () => {
    const constraints = mediaConstraints(undefined, off, true)
    expect(constraints.echoCancellation).toBe(true)
    expect(constraints.noiseSuppression).toBe(true)
    expect(constraints.autoGainControl).toBe(true)
  })

  it('без принудительного режима выключенное остаётся выключенным', () => {
    const constraints = mediaConstraints(undefined, off, false)
    expect(constraints.echoCancellation).toBe(false)
  })

  it('запрашивает конкретное устройство только когда оно выбрано', () => {
    expect(mediaConstraints('mic-1', off).deviceId).toEqual({ exact: 'mic-1' })
    expect('deviceId' in mediaConstraints(undefined, off)).toBe(false)
    // Пустая строка — это «устройство не выбрано», а не устройство с пустым id.
    expect('deviceId' in mediaConstraints('', off)).toBe(false)
  })
})

describe('порядок подавителя щелчков', () => {
  it('каждому тракту свой профиль', () => {
    expect(clickSuppressionProfile('off')).toBe('balanced')
    expect(clickSuppressionProfile('browser')).toBe('balanced')
    // «Умное» подавитель не поднимает, профиль вырождается в осторожный balanced.
    expect(clickSuppressionProfile('smartnet')).toBe('balanced')
    expect(clickSuppressionProfile('deep')).toBe('strong')
  })

  it('ставит его перед моделью, чтобы она не размыла фронт клика', () => {
    // Только DeepFilterNet: он сглаживает фронт удара. «Умное» подавитель щелчков
    // больше не поднимает вовсе, поэтому и порядок для него не встаёт.
    expect(clickSuppressorRunsBeforeDenoiser('deep', true, true)).toBe(true)
    expect(clickSuppressorRunsBeforeDenoiser('smartnet', true, true)).toBe(false)
  })

  it('без живых узлов порядок не меняем', () => {
    expect(clickSuppressorRunsBeforeDenoiser('deep', false, true)).toBe(false)
    expect(clickSuppressorRunsBeforeDenoiser('deep', true, false)).toBe(false)
    expect(clickSuppressorRunsBeforeDenoiser('browser', true, true)).toBe(false)
  })
})

describe('что «Умное» берёт на себя', () => {
  it('подавитель щелчков в «Умном» больше не поднимается — v54 давит сам', () => {
    expect(effectiveClickSuppression('smartnet', false)).toBe(false)
    expect(effectiveClickSuppression('smartnet', true)).toBe(false)
    // Модель поднялась — подавитель не нужен даже при включённом тумблере.
    expect(effectiveClickSuppression('smartnet', true, true)).toBe(false)
  })

  it('упавшая модель уступает тумблеру: во fallback щелчки подавляет подавитель', () => {
    expect(effectiveClickSuppression('smartnet', true, false)).toBe(true)
    expect(effectiveClickSuppression('smartnet', false, false)).toBe(false)
    // Режим не нейросетевой — статус модели ему не указ.
    expect(effectiveClickSuppression('browser', true, false)).toBe(true)
    expect(effectiveClickSuppression('deep', true, false)).toBe(true)
  })

  it('остальные режимы слушаются тумблера', () => {
    expect(effectiveClickSuppression('deep', false)).toBe(false)
    expect(effectiveClickSuppression('deep', true)).toBe(true)
    expect(effectiveClickSuppression('browser', false)).toBe(false)
    expect(effectiveClickSuppression('browser', true)).toBe(true)
  })

  it('прежний гейт по расстоянию заменён только в «Умном»', () => {
    // Своя близкая речь отделяется внутри модели; старая эвристика по уровню и
    // яркости поверх неё резала бы речь дважды.
    expect(effectiveOwnVoiceGate('smartnet', true)).toBe(false)
    expect(effectiveOwnVoiceGate('smartnet', false)).toBe(false)
    // Упавшая модель не разделяет речь — гейт возвращается на тумблер.
    expect(effectiveOwnVoiceGate('smartnet', true, false)).toBe(true)
    expect(effectiveOwnVoiceGate('smartnet', false, false)).toBe(false)
    expect(effectiveOwnVoiceGate('deep', true)).toBe(true)
    expect(effectiveOwnVoiceGate('browser', true)).toBe(true)
  })
})

describe('cameraConstraints', () => {
  it('просит 720p и не больше 30 кадров', () => {
    const constraints = cameraConstraints()
    expect(constraints.width).toEqual({ ideal: 1280 })
    expect(constraints.height).toEqual({ ideal: 720 })
    expect(constraints.frameRate).toEqual({ ideal: 30, max: 30 })
  })

  it('запрашивает конкретную камеру только когда она выбрана', () => {
    expect(cameraConstraints('cam-1').deviceId).toEqual({ exact: 'cam-1' })
    expect('deviceId' in cameraConstraints()).toBe(false)
  })
})

describe('sameSet', () => {
  it('сравнивает по составу, а не по порядку', () => {
    expect(sameSet(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true)
  })

  it('различает разный состав и размер', () => {
    expect(sameSet(new Set(['a']), new Set(['b']))).toBe(false)
    expect(sameSet(new Set(['a']), new Set(['a', 'b']))).toBe(false)
    expect(sameSet(new Set(['a', 'b']), new Set(['a']))).toBe(false)
  })

  it('два пустых набора одинаковы', () => {
    expect(sameSet(new Set(), new Set())).toBe(true)
  })
})

describe('asError', () => {
  it('пропускает настоящую ошибку без подмены', () => {
    const original = new Error('исходная')
    expect(asError(original, 'запасная')).toBe(original)
  })

  it('заворачивает не-ошибку в запасное сообщение', () => {
    expect(asError('строка', 'запасная').message).toBe('запасная')
    expect(asError(undefined, 'запасная').message).toBe('запасная')
    expect(asError({ code: 500 }, 'запасная').message).toBe('запасная')
  })
})

describe('обводка говорящего у самого себя', () => {
  // Порог тот же, что для чужих дорожек: своя обводка должна загораться ровно тогда,
  // когда её видят остальные.
  it('загорается при голосе выше порога', () => {
    expect(selfIsSpeaking(SPEAKING_RMS + 0.01, false, true)).toBe(true)
  })

  it('молчит на фоне ниже порога', () => {
    expect(selfIsSpeaking(SPEAKING_RMS - 0.001, false, true)).toBe(false)
    expect(selfIsSpeaking(0, false, true)).toBe(false)
  })

  it('не обманывает в mute — собеседники нас не слышат', () => {
    expect(selfIsSpeaking(0.5, true, true)).toBe(false)
  })

  it('не обманывает при закрытом гейте (рация не нажата, голос не сработал)', () => {
    expect(selfIsSpeaking(0.5, false, false)).toBe(false)
  })
})

describe('стабильная обводка говорящего', () => {
  it('удерживает обводку в короткой паузе между словами', () => {
    const activeUntil = new Map<string, number>()

    expect(speakingWithHold(new Set(['alice']), activeUntil, 1_000)).toEqual(new Set(['alice']))
    expect(speakingWithHold(new Set(), activeUntil, 1_000 + SPEAKING_HOLD_MS - 1)).toEqual(new Set(['alice']))
    expect(speakingWithHold(new Set(), activeUntil, 1_000 + SPEAKING_HOLD_MS)).toEqual(new Set())
  })

  it('продлевает обводку по каждому новому фрагменту речи', () => {
    const activeUntil = new Map<string, number>()

    speakingWithHold(new Set(['alice']), activeUntil, 1_000)
    speakingWithHold(new Set(['alice']), activeUntil, 1_300)
    expect(speakingWithHold(new Set(), activeUntil, 1_300 + SPEAKING_HOLD_MS - 1)).toEqual(new Set(['alice']))
  })
})

describe('уровень речи из WebRTC-статистики', () => {
  it('использует прямой audioLevel, когда браузер его отдаёт', () => {
    expect(audioLevelFromStats(0.25, { energy: 4, duration: 8 }, null)).toBe(0.25)
  })

  it('восстанавливает RMS из прироста энергии на Android', () => {
    const previous = { energy: 1, duration: 10 }
    const current = { energy: 1.04, duration: 11 }
    expect(audioLevelFromStats(null, current, previous)).toBeCloseTo(0.2, 6)
  })

  it('не считает сброшенные или неподвижные счётчики голосом', () => {
    expect(audioLevelFromStats(null, { energy: 1, duration: 10 }, null)).toBeNull()
    expect(audioLevelFromStats(null, { energy: 1, duration: 10 }, { energy: 1, duration: 10 })).toBe(0)
  })
})

describe('лимитер на пути микрофона', () => {
  // Лимитер страхует только собственное усиление входа. На 100% он лишний, а вреден
  // вполне ощутимо: компрессор с отпусканием 120 мс проваливает голос на каждом
  // громком щелчке — например, когда печатаешь и говоришь одновременно.
  it('не нужен при усилении 100% и ниже', () => {
    expect(voiceLimiterNeeded(100)).toBe(false)
    expect(voiceLimiterNeeded(60)).toBe(false)
  })

  it('нужен, когда вход задран выше 100%', () => {
    expect(voiceLimiterNeeded(150)).toBe(true)
    expect(voiceLimiterNeeded(101)).toBe(true)
  })
})

describe('граф Web Audio на пути микрофона', () => {
  // Граф ослабляет браузерные шумо- и эхоподавление, поэтому поднимается только
  // ради усиления или реально работающей активации голосом.
  it('не нужен при усилении 100% и выключенной активации (порог 0)', () => {
    expect(micGraphNeeded(false, 100, 'vad', 0)).toBe(false)
    expect(micGraphNeeded(false, 100, 'open', 0)).toBe(false)
    expect(micGraphNeeded(false, 100, 'ptt', 0)).toBe(false)
  })

  it('нужен, когда активация голосом действительно включена', () => {
    expect(micGraphNeeded(false, 100, 'vad', 0.02)).toBe(true)
  })

  it('нужен ради усиления, даже без активации', () => {
    expect(micGraphNeeded(false, 140, 'open', 0)).toBe(true)
    expect(micGraphNeeded(false, 60, 'open', 0)).toBe(true)
  })

  // Нейросети без графа взяться неоткуда: она живёт узлом в этом самом графе.
  it('нужен ради работающей нейросети', () => {
    expect(micGraphNeeded(false, 100, 'open', 0, true)).toBe(true)
  })

  // Выбранный, но не поднявшийся шумодав — не повод держать граф: он бы только
  // ослабил браузерную обработку, ничего не дав взамен.
  it('не поднимается ради нейросети, которая не завелась', () => {
    expect(micGraphNeeded(false, 100, 'open', 0, false)).toBe(false)
  })

  // Гейт «только мой голос» — такой же узел графа, как и шумодав.
  it('нужен ради гейта «только мой голос»', () => {
    expect(micGraphNeeded(false, 100, 'open', 0, false, true)).toBe(true)
  })

  it('нужен ради подавителя щелчков', () => {
    expect(micGraphNeeded(false, 100, 'open', 0, false, false, true)).toBe(true)
  })

  it('на Android не поднимается никогда — там прямой путь важнее', () => {
    expect(micGraphNeeded(true, 140, 'vad', 0.02)).toBe(false)
    expect(micGraphNeeded(true, 100, 'open', 0, true)).toBe(false)
    expect(micGraphNeeded(true, 100, 'open', 0, false, true)).toBe(false)
  })
})

describe('передающий гейт', () => {
  it('открытый режим передаёт всегда', () => {
    expect(transmitGateOpen('open', false, 0, false)).toBe(true)
  })

  it('рация передаёт только при нажатой клавише', () => {
    expect(transmitGateOpen('ptt', true, 0, false)).toBe(true)
    expect(transmitGateOpen('ptt', false, 0, true)).toBe(false)
  })

  it('активация голосом открывает гейт по свежему звуку и закрывает в тишине', () => {
    expect(transmitGateOpen('vad', false, 0.02, true)).toBe(true)
    expect(transmitGateOpen('vad', false, 0.02, false)).toBe(false)
  })

  // Ключевой случай: порог 0 = активация выключена, графа нет, hangover продлевать
  // некому. Не будь этой ветки — микрофон закрылся бы навсегда.
  it('при нулевом пороге микрофон остаётся открытым, а не замолкает навсегда', () => {
    expect(transmitGateOpen('vad', false, 0, false)).toBe(true)
  })
})
