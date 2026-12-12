// Чистые помощники медиа-транспорта: ограничения захвата и статистика для детектора
// акустической заводки. Вынесены из tarnMediaTransport, потому что это единственная
// его часть, которую можно проверить без WebRTC и живого звонка.

// Шумоподавление — ровно ОДИН режим, а не набор независимых флагов. Браузерный шумодав
// (WebRTC APM на захвате) перед нейросетевым отдал бы модели уже перекроенный спектр, а
// та обучена на сыром шуме: на выходе металлический призвук и съеденные хвосты слов,
// плюс лишний процессор. Поэтому нейросетевые режимы ЗАМЕНЯЮТ браузерный.
//
//   'smartnet' — «Умное», наша полнодиапазонная SmartNet: 48 кГц, окно 20 мс, шаг 10 мс,
//                собственные веса и потоковое состояние. Заменила прежний каскад
//                'neural' (RNNoise + GTCRN + near-field refiner) — тот сравнение
//                проиграл и убран, чтобы не держать два «умных» режима рядом.
//                Сохранённый выбор 'neural' переносится сюда (см. VoiceProvider).
//   'deep'   — DeepFilterNet 3: фильтрация по бинам, вытягивает нестационарный шум,
//              но 24 МБ ассетов и задержка около 40 мс.
//
// Оба требуют прогона звука через Web Audio (см. micGraphNeeded).
export type NoiseSuppressionMode = 'off' | 'browser' | 'smartnet' | 'deep'
export type ClickSuppressionProfile = 'balanced' | 'smart' | 'smartnet-v2' | 'strong'

// Режимы, которые считает нейросеть внутри приложения, а не браузер на захвате.
export function isNeuralMode(mode: NoiseSuppressionMode): boolean {
  return mode === 'smartnet' || mode === 'deep'
}

export function hasIntegratedNoiseFeatures(mode: NoiseSuppressionMode): boolean {
  return mode === 'smartnet'
}

// Отдельный transient-фильтр подстраиваем под тот сигнал, который он получает.
// DeepFilterNet идёт с самым агрессивным профилем и ставит фильтр ДО модели (она
// размывает фронт удара, см. clickSuppressorRunsBeforeDenoiser). Браузерный/выключенный
// тракт при ручном включении оставляем осторожным: там фильтр видит необработанную речь
// и легко испортит её. «Умное» подавитель больше не поднимает вовсе.
export function clickSuppressionProfile(mode: NoiseSuppressionMode): ClickSuppressionProfile {
  if (mode === 'deep') return 'strong'
  return 'balanced'
}

// «Умное» БОЛЬШЕ НЕ ведёт отдельный подавитель ударов. Слепой A/B на 8 источниках
// (мышь+тачпад+клавиатура, включая невиденные) не услышал разницы v54 против
// v54+ClickSuppressorV2, а объективно чистый v54 давил щелчок поверх речи даже сильнее
// (медиана 22.6 против 15.5 дБ) и держал речь на 1.4 дБ вернее — при цене ClickV2 в 8 мс
// задержки и постоянного воркета. Поэтому v54 давит щелчки сам, а ClickSuppressorV2
// остаётся только у «Сильного»/DeepFilterNet, где модель размывает фронт удара.
// SmartNet clicks-v1 now adds its own speech-protected pause attenuation. That
// integrated stage is separate from the legacy transient ClickSuppressorV2.
// Остальные режимы слушаются тумблера.
//
// denoiserActive — «модель реально поднялась», а не «режим выбран». Пока модель
// работает, щелчки давит она; упавшая модель оставила бы их вообще без подавителя,
// а тумблер в «Умном» скрыт. Поэтому во fallback подавитель слушает тумблер, как в
// остальных режимах: тракт становится ровно равен «Обычному» — там граф и так
// поднимается ради подавителя.
export function effectiveClickSuppression(
  mode: NoiseSuppressionMode,
  requested: boolean,
  denoiserActive = true,
): boolean {
  if (mode === 'smartnet') return denoiserActive ? false : requested
  return requested
}

// «Умное» само отделяет близкую речь от дальней. Прежняя эвристика по уровню и яркости
// поверх неё резала бы речь дважды. Остальные режимы сохраняют явный тумблер, включая
// «Сильное»/DeepFilterNet.
// Как и подавитель щелчков: разделение речи — работа модели, поэтому без
// поднявшейся модели гейт возвращается на тумблер, а не молча исчезает во fallback.
export function effectiveOwnVoiceGate(
  mode: NoiseSuppressionMode,
  requested: boolean,
  denoiserActive = true,
): boolean {
  if (hasIntegratedNoiseFeatures(mode)) return denoiserActive ? false : requested
  return requested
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

// Mobile devices keep the microphone on the direct WebRTC path. Their voice
// processing is therefore a platform policy rather than three optional effects:
// disabling any of them commonly reintroduces speaker echo or unstable levels.
export function mobileAudioProcessing(): AudioProcessingOptions {
  return {
    echoCancellation: true,
    noiseSuppression: 'browser',
    autoGainControl: true,
    // Гейт и подавитель щелчков живут в графе Web Audio, а на мобильных микрофон идёт
    // мимо него.
    ownVoiceOnly: false,
    clickSuppression: false,
  }
}

export function hasActiveVoiceSession(voiceChannelId: string | null, personalCallStatus: string | null): boolean {
  return voiceChannelId !== null || personalCallStatus !== null
}

// Собеседника можно не только приглушить, но и поднять вдвое: у тихо говорящих или
// с дальним микрофоном ста процентов не хватает, а системная громкость поднимает
// заодно и всех остальных.
//
// Выше единицы это работает только там, где звук проходит через Web Audio: у
// HTMLMediaElement.volume потолок ровно 1, сколько ему ни задавай. Транспорт для
// этого пропускает чужой звук через усилитель и возвращает элементу поток из графа
// (см. tarnMediaTransport). Где графа нет — на Android, где вторая ветка Web Audio
// даёт заводку, — усиление недоступно, и это не молчаливая осечка: intoUsableVolume
// говорит, какой потолок действует.
// Вдвое по амплитуде — это всего +6 дБ, а субъективная громкость удваивается около
// +10 дБ, то есть при усилении примерно втрое. Поэтому потолок здесь выше, чем
// просится на глаз: 400 % = +12 дБ, и на таком запасе тихого собеседника слышно как
// громкого.
//
// Столько можно давать только потому, что усиление идёт по голосу, а не по
// постоянному уровню: комфортный шум, который отправитель подмешивает в паузы, на
// таком усилении звучал бы шипением, поэтому в паузах усиление снимается до единицы
// (см. updateBoostGates в tarnMediaTransport). Клиппинг страхует лимитер там же.
export const MAX_USER_VOLUME = 4
export const MAX_USER_VOLUME_WITHOUT_GRAPH = 1

export function clampUserVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(MAX_USER_VOLUME, volume)) : 1
}

export function maxUserVolume(canAmplify: boolean): number {
  return canAmplify ? MAX_USER_VOLUME : MAX_USER_VOLUME_WITHOUT_GRAPH
}

export interface RemoteVolumeSettings {
  elementVolume: number
  elementMuted: boolean
  gain: number
}

// Куда какое усиление положить. Отдельной функцией, потому что ошибиться здесь легко
// и молча: когда элемент питается потоком из графа, всё усиление уже сделано узлом, и
// вторая громкость на самом элементе умножила бы его ещё раз.
export function remoteVolumeSettings(
  volume: number,
  hasGraph: boolean,
  deafened: boolean,
): RemoteVolumeSettings {
  const wanted = deafened ? 0 : clampUserVolume(volume)
  return {
    // Пока усиления не просят, играет элемент, а узел молчит. Когда просят — ровно
    // наоборот: иначе один и тот же голос пойдёт двумя путями сразу и сложится сам
    // с собой с разной задержкой.
    elementVolume: hasGraph ? 0 : Math.min(1, wanted),
    elementMuted: deafened || wanted <= 0 || hasGraph,
    gain: hasGraph ? wanted : 0,
  }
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
  // Только «Сильное»: «Умное» подавитель щелчков больше не поднимает (см.
  // effectiveClickSuppression), так что clickSuppressorActive у него и не бывает.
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
  const neuralMode = isNeuralMode(processing.noiseSuppression)
  const neuralProcessing = neuralActive && neuralMode
  return {
    // В нейрорежимах обработка не настраивается пользователем: AEC всегда
    // включён (на гарнитуре он почти не заметен, на динамиках без него эхо
    // вернётся сразу), тумблеры для этих режимов в UI не показываются.
    echoCancellation: forceVoiceProcessing || neuralMode || processing.echoCancellation,
    noiseSuppression: forceVoiceProcessing || browserNoiseSuppression(processing.noiseSuppression, neuralActive),
    // Browser AGC стоит до Web Audio и поднимает комнатный шум до GTCRN/DFN. Для
    // работающей нейросети пользовательский флаг реализует наш post-denoise leveler;
    // при fallback AGC снова включится вместе с браузерным шумоподавлением.
    autoGainControl: forceVoiceProcessing || (neuralMode ? !neuralProcessing : processing.autoGainControl),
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

// Фиксированного порога мало. Замерено на настоящей речи (окно анализатора 42 мс,
// опрос 25 мс, та же выдержка): при обычном уровне разговора −21 дБFS обводка горит
// 98 % времени речи, но у тихого микрофона на −33 дБFS уже 80 %, а на −36 дБFS 39 %.
// Со стороны это и есть «говорю без остановки, а индикация прыгает».
//
// Поэтому порог считается от СОБСТВЕННОЙ тишины говорящего: речь — это всегда
// «заметно громче, чем когда он молчит». Оценка фона ползёт вверх очень медленно
// (речь её не поднимает) и падает быстро (въехавший гул учитывается за пару секунд).
// Запас 3 (≈9.5 дБ над собственной тишиной). Замерено на настоящей речи: и 3, и 4
// дают 99 % ровной обводки на любом уровне, но 3 оставляет больше зазора там, где
// у говорящего небольшой перепад между слогами.
export const SPEAKING_FLOOR_MARGIN = 3

// Нижняя граница была подобрана для прежнего 8-битного измерения: 1/128 ≈ 0.0078.
// TarnMedia теперь читает float RMS, но этот порог сохраняем до отдельной проверки
// индикации на реальном микрофоне: точность измерения не заменяет настройку порога.
//
// Прежние 0.004 были вдвое мельче шага, и на этом ломалась обводка при нейрошумодаве
// (жалоба 2026-08-21: горит постоянно). Он единственный отдаёт НАСТОЯЩИЙ цифровой
// ноль: оценка фона обваливается в него за 700 мс, порог упирается в минимум — а
// минимум был НИЖЕ реального фона тихой комнаты (замерено в живом графе: 0.0056).
// Стоило модели перестать давить в ноль, как тот же фон, безобидный в обычном
// режиме, оказывался выше порога, и обводка горела все ~17 с, пока оценка ползёт
// вверх по 42-секундной постоянной. Каждый провал в ноль взводил ловушку заново.
// Симуляция на этих числах: 29.4 % тишины с 0.004 против 0 % с минимумом 1/128.
export const SPEAKING_FLOOR_MIN = 1 / 128
const FLOOR_RISE_MS = 42_000
// Падение быстрое: оценка стартует с первого замера, а он вполне может прийтись на
// пик речи, и до правды её надо довести за секунды, а не за полминуты. 700 мс против
// 1250 вдвое сокращают этот разогрев и при этом ничего не меняют ни на речи, ни на
// шуме (замерено); 400 мс уже начинают зажигать обводку от ровного фона.
const FLOOR_FALL_MS = 700

/** Порог обводки для одного говорящего, подстроенный под его собственный фон.
 *
 * Ограничен сверху нынешним SPEAKING_RMS, и это важно: без ограничения в шумной
 * комнате фон поднимал бы порог ВЫШЕ речи, и обводка ломалась бы там, где сейчас
 * работает (замерено: речь −21 дБFS при шуме −30 дБFS — 97 % → 56 %). С ограничением
 * порог умеет только опускаться, поэтому ничего, что зажигается сегодня, не погаснет.
 */
export class SpeakingFloor {
  private floor: number | null = null
  private lastAt = 0
  private threshold = SPEAKING_RMS

  /** Обновить оценку фона новым замером и вернуть порог. */
  update(level: number, now: number): number {
    if (this.floor === null) {
      this.floor = level
    } else {
      // Опрос своего микрофона идёт вчетверо чаще, чем чужих дорожек, поэтому
      // сглаживание считается от времени, а не от числа замеров.
      const elapsed = Math.max(0, Math.min(1000, now - this.lastAt))
      const tau = level > this.floor ? FLOOR_RISE_MS : FLOOR_FALL_MS
      this.floor += (level - this.floor) * (1 - Math.exp(-elapsed / tau))
    }
    this.lastAt = now
    this.threshold = Math.min(
      SPEAKING_RMS,
      Math.max(this.floor * SPEAKING_FLOOR_MARGIN, SPEAKING_FLOOR_MIN),
    )
    return this.threshold
  }

  /** Последний порог без обновления фона — для второго потребителя того же замера. */
  current(): number {
    return this.threshold
  }
}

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
export function selfIsSpeaking(
  level: number,
  muted: boolean,
  gateOpen: boolean,
  threshold = SPEAKING_RMS,
): boolean {
  return !muted && gateOpen && level > threshold
}

// Режим передачи микрофона: открытый, активация голосом, рация.
export type TransmitMode = 'open' | 'vad' | 'ptt'

// Нужен ли графу Web Audio (усиление + анализатор) — он ослабляет браузерные
// эхо-/шумоподавление, поэтому поднимается только ради усиления или РАБОТАЮЩЕЙ
// активации голосом. Порог 0 = активация выключена, платить качеством не за что.
// neuralActive — снова «нейросеть реально поднялась», а не «выбрана в настройках»:
// не завёлся wasm — графу взяться неоткуда и незачем.
export function micGraphNeeded(
  mobileAudioPath: boolean,
  micGain: number,
  mode: TransmitMode,
  vadThreshold: number,
  neuralActive = false,
  ownVoiceOnly = false,
  clickSuppression = false,
): boolean {
  if (mobileAudioPath) return false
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
