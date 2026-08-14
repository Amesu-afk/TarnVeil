import { isTranslatable, textForDetection, translateBody } from './segments'

// Перевод сообщений — НА УСТРОЙСТВЕ, через встроенный в браузер переводчик
// (Translator API, Chrome/Edge 138+).
//
// Почему не облачный сервис. Личка в TarnVeil сквозная (см. lib/crypto/e2ee.ts): сервер
// не может прочитать переписку по построению. Отправлять расшифрованный текст в чужой
// API означало бы отдать третьей стороне ровно то, что мы прячем от собственного
// сервера, — та же ошибка, из-за которой из проекта убрали Вебвизор Метрики
// (см. lib/metrics.ts). Здесь текст не покидает устройство вовсе.
//
// Плата: работает только там, где есть API — Chrome/Edge, оболочка Tauri на Windows
// (WebView2) и Android WebView. В Firefox и Safari перевода не будет; интерфейс обязан
// говорить об этом честно, а не молча ничего не делать. Место под облачный запасной
// движок оставлено в TranslationEngine — добавить реализацию можно не трогая вызовы.

export type EngineAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable'

// --- Типы встроенного API. В lib.dom их пока нет, поэтому описываем сами. ---
interface DownloadMonitor {
  addEventListener(type: 'downloadprogress', listener: (event: { loaded: number }) => void): void
}
interface TranslatorInstance {
  translate(text: string): Promise<string>
  destroy?(): void
}
interface TranslatorFactory {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<EngineAvailability>
  create(options: {
    sourceLanguage: string
    targetLanguage: string
    monitor?: (monitor: DownloadMonitor) => void
  }): Promise<TranslatorInstance>
}
interface DetectionResult {
  detectedLanguage: string
  confidence: number
}
interface DetectorInstance {
  detect(text: string): Promise<DetectionResult[]>
}
interface DetectorFactory {
  availability(): Promise<EngineAvailability>
  create(options?: { monitor?: (monitor: DownloadMonitor) => void }): Promise<DetectorInstance>
}
type TranslationGlobals = {
  Translator?: TranslatorFactory
  LanguageDetector?: DetectorFactory
}

function globals(): TranslationGlobals {
  return globalThis as unknown as TranslationGlobals
}

// Определитель языка редко бывает уверен на коротком «ок»/«ok». Ниже этого порога
// считаем язык неизвестным и НЕ переводим: показать оригинал честнее, чем
// перевести русское «привет» с турецкого.
const MIN_CONFIDENCE = 0.5

// …но одного порога мало. Замеры на живой модели в Chrome 151 (целевой язык — русский):
//
//   test 0.27 · ok 0.38 · nice 0.23 · thanks 0.64 · how are you 1.00
//
// То есть ровно короткие реплики, которых в чате большинство, не дотягивали до 0.5 и
// оставались без перевода — и БЕЗ ЕДИНОГО СЛЕДА в интерфейсе: ни перевода, ни кнопки,
// ни подписи. Человек с включённым переводом видел просто английский текст и решал,
// что переводчик не работает.
//
// Спасает письменность. Опасность низкой уверенности не в самой цифре, а в том, что
// «да» (sr 0.38) или «норм» (tg 0.45) уедут переводиться с сербского на русский. Но это
// всегда слова НА ПИСЬМЕННОСТИ ЧИТАТЕЛЯ. Если же письменность текста отличается от
// письменности целевого языка, то текст точно не на языке читателя — и слабая догадка
// становится безопасной: хуже оригинала, которого читатель не понимает, не будет.
const WEAK_CONFIDENCE = 0.1

type Script = 'latin' | 'cyrillic' | 'han' | 'other'

function scriptOfText(text: string): Script {
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const top = Math.max(latin, cyrillic, han)
  if (!top) return 'other'
  if (top === latin) return 'latin'
  if (top === cyrillic) return 'cyrillic'
  return 'han'
}

// Письменность языка спрашиваем у Intl, а не держим свою таблицу: определитель
// возвращает какие угодно коды, а таблица на сотню языков устареет молча.
//
// ВАЖНО: спрашиваем по БАЗОВОМУ коду. У 'ar-Latn' (так определитель читает «wtf»)
// письменность явно указана латиницей, и такой кандидат прошёл бы проверку, после чего
// английское словечко переводилось бы с арабского. По базовому 'ar' Intl отвечает
// 'Arab' — кандидат отсеивается, и берётся следующий, настоящий.
function scriptOfLanguage(code: string): Script {
  try {
    const script = new Intl.Locale(baseLanguage(code)).maximize().script
    if (script === 'Latn') return 'latin'
    if (script === 'Cyrl') return 'cyrillic'
    if (script === 'Hans' || script === 'Hant' || script === 'Hani') return 'han'
    return 'other'
  } catch {
    return 'other'
  }
}

// Кэш переводов держим ТОЛЬКО в памяти. В localStorage его класть нельзя: это открытый
// текст сквозной переписки, который иначе осел бы на диске в обход всего E2EE.
const MAX_CACHE = 2000
const cache = new Map<string, string>()
const inFlight = new Map<string, Promise<string | null>>()

const translators = new Map<string, Promise<TranslatorInstance>>()
let detector: Promise<DetectorInstance> | null = null

// Определение языка и доступность пары спрашиваются на КАЖДОЕ видимое сообщение, а
// история прокручивается сотнями. Оба ответа для одного текста/пары неизменны в рамках
// сессии, поэтому запоминаем — иначе прокрутка чата будила бы модель без нужды.
const detectionCache = new Map<string, string | null>()
const availabilityCache = new Map<string, Promise<EngineAvailability>>()

export function deviceTranslationSupported(): boolean {
  const g = globals()
  return typeof g.Translator !== 'undefined' && typeof g.LanguageDetector !== 'undefined'
}

// Код языка до базового субтега: определитель возвращает и 'zh-Hant', и 'pt-BR',
// а сравнивать с языком интерфейса надо по основе.
export function baseLanguage(code: string): string {
  return code.split('-')[0].toLowerCase()
}

function pairKey(source: string, target: string): string {
  return `${source}>${target}`
}

export function pairAvailability(source: string, target: string): Promise<EngineAvailability> {
  const key = pairKey(source, target)
  const known = availabilityCache.get(key)
  if (known) return known
  const g = globals()
  if (!g.Translator) return Promise.resolve('unavailable')
  const query = g.Translator.availability({ sourceLanguage: source, targetLanguage: target }).catch(
    (): EngineAvailability => 'unavailable'
  )
  availabilityCache.set(key, query)
  return query
}

// ВАЖНО: первое обращение к незагруженной паре скачивает модель, а браузер требует на
// это жест пользователя — вызов из эффекта падает с NotAllowedError. Поэтому докачку
// инициирует кнопка в настройках (см. TranslationProvider.prepare), а не автозапуск.
function translatorFor(source: string, target: string, onProgress?: (ratio: number) => void): Promise<TranslatorInstance> {
  const key = pairKey(source, target)
  const existing = translators.get(key)
  if (existing) return existing
  const g = globals()
  if (!g.Translator) return Promise.reject(new Error('Translator API недоступен'))
  const created = g.Translator.create({
    sourceLanguage: source,
    targetLanguage: target,
    monitor: onProgress
      ? (monitor) => monitor.addEventListener('downloadprogress', (event) => onProgress(event.loaded))
      : undefined,
  }).catch((error) => {
    // Неудачную попытку из кэша убираем — иначе одна осечка (нет жеста, нет сети)
    // навсегда похоронила бы пару до перезагрузки страницы.
    translators.delete(key)
    throw error
  })
  translators.set(key, created)
  return created
}

export async function prepareTranslator(
  source: string,
  target: string,
  onProgress?: (ratio: number) => void
): Promise<void> {
  await translatorFor(source, target, onProgress)
  // После докачки пара стала 'available' — забываем прежний ответ, иначе остальные
  // сообщения на этом языке так и висели бы с кнопкой «Перевести».
  availabilityCache.delete(pairKey(source, target))
}

function detectorInstance(): Promise<DetectorInstance> {
  if (detector) return detector
  const g = globals()
  if (!g.LanguageDetector) return Promise.reject(new Error('LanguageDetector API недоступен'))
  detector = g.LanguageDetector.create().catch((error) => {
    detector = null
    throw error
  })
  return detector
}

// С какого языка переводить текст на target. null — «неизвестно, лучше не трогать».
export async function detectLanguage(text: string, target: string): Promise<string | null> {
  const sample = textForDetection(text)
  if (!sample) return null
  // Ответ зависит от целевого языка (см. слабых кандидатов ниже), поэтому он в ключе.
  const key = `${baseLanguage(target)} ${sample}`
  const known = detectionCache.get(key)
  if (known !== undefined) return known
  let results: DetectionResult[]
  try {
    results = await (await detectorInstance()).detect(sample)
  } catch {
    // Осечка самого определителя (модель не поднялась, вкладка ушла в фон) — это НЕ
    // «язык неизвестен». Запомнить её значило бы похоронить перевод этого текста до
    // перезагрузки страницы; лучше промолчать один раз и попробовать снова.
    return null
  }
  const language = pickSource(results, sample, target)
  if (detectionCache.size >= MAX_CACHE) {
    const oldest = detectionCache.keys().next().value
    if (oldest !== undefined) detectionCache.delete(oldest)
  }
  detectionCache.set(key, language)
  return language
}

function pickSource(results: DetectionResult[], sample: string, target: string): string | null {
  const top = results[0]
  if (top && top.confidence >= MIN_CONFIDENCE) return baseLanguage(top.detectedLanguage)

  // Уверенности не хватило. Доверяем догадке, только если текст написан не той
  // письменностью, что язык читателя, — тогда «оставить как есть» заведомо неверно.
  const textScript = scriptOfText(sample)
  if (textScript === 'other' || textScript === scriptOfLanguage(target)) return null
  const candidate = results.find(
    (r) =>
      r.confidence >= WEAK_CONFIDENCE &&
      // 'und' — «не знаю»; для Intl это валидный код, который maximize() разворачивает
      // в английский, так что молча притворился бы латиницей.
      baseLanguage(r.detectedLanguage) !== 'und' &&
      baseLanguage(r.detectedLanguage) !== baseLanguage(target) &&
      scriptOfLanguage(r.detectedLanguage) === textScript
  )
  return candidate ? baseLanguage(candidate.detectedLanguage) : null
}

export interface TranslationOutcome {
  text: string
  sourceLanguage: string
}

// Перевести текст сообщения на target. null означает «переводить не нужно или нечем»:
// тот же язык, нет букв, модель недоступна. Вызывающая сторона показывает оригинал.
export async function translateMessage(text: string, target: string): Promise<TranslationOutcome | null> {
  if (!deviceTranslationSupported() || !isTranslatable(text)) return null

  const source = await detectLanguage(text, target)
  if (!source || source === baseLanguage(target)) return null

  const key = `${source}>${target} ${text}`
  const cached = cache.get(key)
  if (cached !== undefined) return { text: cached, sourceLanguage: source }

  const pending = inFlight.get(key) ?? runTranslation(key, text, source, target)
  const result = await pending
  return result === null ? null : { text: result, sourceLanguage: source }
}

function runTranslation(key: string, text: string, source: string, target: string): Promise<string | null> {
  const task = (async () => {
    try {
      const translator = await translatorFor(source, target)
      const joined = await translateBody(text, (part) => translator.translate(part))
      if (cache.size >= MAX_CACHE) {
        // Простое вытеснение самого раннего: Map хранит порядок вставки, а точный LRU
        // ради подписей под сообщениями не окупается.
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(key, joined)
      return joined
    } catch {
      // Модель не скачана, нет жеста, отвалилась пара — показываем оригинал.
      return null
    } finally {
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, task)
  return task
}

// Для тестов: состояние модуля глобальное, между проверками его надо обнулять.
export function resetTranslationCacheForTests(): void {
  cache.clear()
  inFlight.clear()
  translators.clear()
  detectionCache.clear()
  availabilityCache.clear()
  detector = null
}
