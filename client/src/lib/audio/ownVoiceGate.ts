// Гейт «только мой голос»: приглушает всё, что звучит НЕ у самого микрофона —
// разговор в комнате, телевизор, голос из чужих наушников.
//
// Зачем отдельно от шумодава: и SmartNet, и DeepFilterNet обучены отличать РЕЧЬ от
// шума, а чужой голос для них — такая же речь, как твоя, и проходит насквозь. Отделить
// «свою» речь от «чужой» модель не может в принципе, не зная, чей голос свой.
//
// Обычный ответ индустрии — попросить записать образец голоса и вычислять эмбеддинг
// говорящего. Здесь образец не нужен: профиль набирается САМ из первых же секунд
// разговора. Опора на физику, а не на тембр — свой рот всегда ближе к микрофону, чем
// любой источник в комнате:
//   • уровень: собственная речь на 15–30 дБ громче речи с двух метров;
//   • яркость: дальний голос теряет верх на воздухе и в отражениях, спектр глуше.
// Оба признака берутся относительно САМОГО СЕБЯ (свой же недавний максимум), поэтому
// ни калибровки, ни порога руками не требуется — гейт подстраивается и под гарнитуру,
// и под микрофон ноутбука в метре от лица.
//
// Чего он не делает: чужой голос, звучащий ОДНОВРЕМЕННО с твоим, никуда не денется —
// в эти моменты канал открыт. Убирается ровно то, что слышно в паузах, а это и есть
// то, на что жалуются собеседники.

// Приглушение вместо полного закрытия: −24 дБ. Ошибка гейта тогда звучит как «слово
// стало тише», а не «слово пропало». Полное закрытие ловило бы фон идеально, но
// съедало бы тихое начало фразы, и это гораздо заметнее.
export const OWN_VOICE_DUCK_GAIN = 0.06

// Кадры приходят с частотой опроса микрофона (25 мс). Коэффициенты сглаживания
// подобраны под этот шаг; при другом шаге поменяется только скорость адаптации.
export const OWN_VOICE_FRAME_MS = 25

// Оценка фона: вниз быстро (тишина наступает сразу), вверх медленно. Обновляется
// только на кадрах НИЖЕ порога открытия — иначе долгая собственная фраза утащила бы
// «фон» вверх за собой, а вместе с ним и порог, и гейт захлопнулся бы на своём же
// голосе (ровно это ловит тест про тихую фразу после громкой).
const FLOOR_DOWN = 0.25
const FLOOR_UP = 0.01

// Оценка своего голоса: вверх — не мгновенно, вниз — с полураспадом около 25 секунд.
// Медленный спад нужен, чтобы профиль пережил обычную паузу в разговоре, но всё же
// обновился, если пересесть дальше от микрофона.
//
// Подъём намеренно неторопливый (постоянная времени около 0,4 с). Быстрый подъём ловится
// на ОДИНОЧНЫХ выбросах: удар по клавише возле микрофона громче речи в несколько раз, и
// с быстрой атакой он один задирал максимум, а вместе с ним и порог — после чего гейт
// начинал глушить собственный голос. Речь длится сотни миллисекунд и до максимума
// доходит всё равно, а щелчок в 10 мс сдвигает его на считаные проценты.
const PEAK_UP = 0.06
// Плюс потолок на один кадр: выброс выше удвоенного максимума считается выбросом, а не
// голосом, и тянет оценку только до этого потолка. Речь громче не становится скачком,
// а удар по клавише бывает и впятеро громче.
const PEAK_OUTLIER_CAP = 2
const PEAK_DECAY = 0.9993
// Пока свой голос ещё не звучал, максимум держим заведомо низким: пороги от него
// получаются крошечными, гейт открыт, и первое слово не срезается.
const PEAK_MIN = 0.02

// Пороги в долях от собственного максимума: открыть на −18 дБ, закрыть на −24 дБ.
// Между ними гистерезис, иначе гейт дребезжал бы на каждом слоге.
const OPEN_RATIO = 0.12
const CLOSE_RATIO = 0.06
// Страховка от «фон громче собственного максимума»: ниже утроенного фона не открываем.
const FLOOR_MARGIN = 3
// Хвост: гейт держится открытым между слогами.
const HANGOVER_MS = 300

// Профиль яркости учим только на заведомо своих кадрах — тех, что близки к максимуму.
const OWN_BRIGHT_LEVEL_RATIO = 0.5
const OWN_BRIGHT_EMA = 0.05
// Признак включается только после секунды собственной речи: до этого судить не по чему.
const OWN_BRIGHT_MIN_SAMPLES = 40
// Глухой звук отвергаем с большим запасом: тихая своя фраза тоже темнее громкой, и
// придираться к ней нельзя.
const OWN_BRIGHT_REJECT = 0.55

export interface OwnVoiceFrame {
  // Нормализованный RMS 0..1 — тот же, что питает индикатор уровня.
  level: number
  // Доля верха в спектре 0..1 (см. spectralBrightness).
  brightness: number
}

// Доля верхних частот в спектре. На вход — байты getByteFrequencyData: это дБ,
// разложенные по шкале 0..255, а не энергия. Для абсолютных измерений так нельзя, но
// здесь величина сравнивается только сама с собой (своя речь против чужой), а по
// наклону спектра байтовая шкала монотонна — этого достаточно.
const LOW_BAND_HZ: [number, number] = [150, 1000]
const HIGH_BAND_HZ: [number, number] = [2000, 6000]

export function spectralBrightness(bins: Uint8Array, binHz: number): number {
  if (!binHz || bins.length === 0) return 0
  const bandMean = ([from, to]: [number, number]): number => {
    const first = Math.max(1, Math.round(from / binHz))
    const last = Math.min(bins.length - 1, Math.round(to / binHz))
    if (last < first) return 0
    let sum = 0
    for (let i = first; i <= last; i++) sum += bins[i]
    return sum / (last - first + 1)
  }
  const low = bandMean(LOW_BAND_HZ)
  const high = bandMean(HIGH_BAND_HZ)
  const total = low + high
  return total > 0 ? high / total : 0
}

// Состояние вынесено наружу и обновляется чистой функцией: так поведение гейта можно
// проверить тестом, не поднимая Web Audio.
export interface OwnVoiceGateState {
  floor: number
  peak: number
  ownBrightness: number
  brightSamples: number
  open: boolean
  openUntil: number
}

export function createOwnVoiceGateState(): OwnVoiceGateState {
  return {
    floor: 0,
    peak: PEAK_MIN,
    ownBrightness: 0,
    brightSamples: 0,
    // Стартуем открытыми: пока о голосе ничего не известно, молчать хуже, чем пропустить
    // лишнее.
    open: true,
    openUntil: 0,
  }
}

// Возвращает, открыт ли гейт для этого кадра. now — метка времени в мс (для хвоста).
export function updateOwnVoiceGate(state: OwnVoiceGateState, frame: OwnVoiceFrame, now: number): boolean {
  const level = Number.isFinite(frame.level) ? Math.max(0, frame.level) : 0
  const peakTarget = Math.min(level, state.peak * PEAK_OUTLIER_CAP)
  state.peak = peakTarget > state.peak
    ? state.peak + (peakTarget - state.peak) * PEAK_UP
    : Math.max(PEAK_MIN, state.peak * PEAK_DECAY)

  // Кадр близко к собственному максимуму — это точно свой голос: учим на нём яркость.
  if (level >= state.peak * OWN_BRIGHT_LEVEL_RATIO && level > state.floor * FLOOR_MARGIN) {
    state.ownBrightness += (frame.brightness - state.ownBrightness) * OWN_BRIGHT_EMA
    if (state.brightSamples < OWN_BRIGHT_MIN_SAMPLES) state.brightSamples++
  }

  const openLevel = Math.max(state.peak * OPEN_RATIO, state.floor * FLOOR_MARGIN)
  const closeLevel = Math.max(state.peak * CLOSE_RATIO, state.floor * FLOOR_MARGIN * 0.8)
  // Фон учим только на кадрах, которые сами не дотянули до порога открытия.
  if (level < openLevel) state.floor += (level - state.floor) * (level < state.floor ? FLOOR_DOWN : FLOOR_UP)

  // Глухой кадр средней громкости — почти наверняка голос из комнаты. Громкие кадры
  // (уже около собственного максимума) не трогаем: там ошибиться дороже.
  const farByTimbre = state.brightSamples >= OWN_BRIGHT_MIN_SAMPLES
    && level < state.peak * OWN_BRIGHT_LEVEL_RATIO
    && frame.brightness < state.ownBrightness * OWN_BRIGHT_REJECT

  if (level >= openLevel && !farByTimbre) {
    state.openUntil = now + HANGOVER_MS
    state.open = true
    return true
  }
  // Ниже порога закрытия гейт можно закрывать, но только когда истёк хвост.
  if (level < closeLevel || farByTimbre) {
    if (now >= state.openUntil) state.open = false
    return state.open
  }
  // Между порогами держим прежнее состояние — это и есть гистерезис.
  return state.open
}

export interface OwnVoiceGate {
  // Узел встаёт последним в цепочке микрофона, ПОСЛЕ анализатора: иначе гейт слышал бы
  // собственный приглушённый выход и защёлкивался бы закрытым навсегда.
  node: GainNode
  update(frame: OwnVoiceFrame, now: number): void
  disconnect(): void
}

// Скорость перехода: открывается почти мгновенно (иначе срежется атака слова),
// закрывается плавно, чтобы приглушение не щёлкало.
const OPEN_TIME_CONSTANT = 0.005
const CLOSE_TIME_CONSTANT = 0.06

export function createOwnVoiceGate(ctx: BaseAudioContext): OwnVoiceGate {
  const node = ctx.createGain()
  node.gain.value = 1
  const state = createOwnVoiceGateState()
  let applied = true

  return {
    node,
    update(frame: OwnVoiceFrame, now: number) {
      const open = updateOwnVoiceGate(state, frame, now)
      if (open === applied) return
      applied = open
      const target = open ? 1 : OWN_VOICE_DUCK_GAIN
      try {
        node.gain.setTargetAtTime(target, ctx.currentTime, open ? OPEN_TIME_CONSTANT : CLOSE_TIME_CONSTANT)
      } catch {
        node.gain.value = target
      }
    },
    disconnect() {
      node.disconnect()
    },
  }
}
