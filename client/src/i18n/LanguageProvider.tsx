import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import generatedEnglish from './en.generated.json'

export type AppLanguage = 'ru' | 'en'

const STORAGE_KEY = 'tarnveil-language'
const CYRILLIC = /\p{Script=Cyrillic}/u
const TRANSLATABLE_ATTRIBUTES = ['aria-label', 'placeholder', 'title'] as const
const USER_CONTENT_SELECTOR = [
  '[data-i18n-skip]',
  '[contenteditable="true"]',
  '.ms-reply-quote',
  '.th-post-content',
  '.ms-search-result-text',
  '.ms-pinned-text',
  '.ms-row-last',
  '.ds-card-preview',
  '.invite-card-desc',
].join(',')

const english = generatedEnglish as Record<string, string>

// A small reviewed layer takes precedence over the generated catalog for prominent
// product copy and for words where a literal machine translation is misleading.
const reviewedEnglish: Record<string, string> = {
  'Общение без лишнего шума': 'Stay connected, without the noise',
  'TarnVeil — мессенджер и сообщества': 'TarnVeil — Messenger and Communities',
  'TarnVeil — чат и голосовые комнаты для друзей': 'TarnVeil — chat and voice rooms for friends',
  'TarnVeil — мессенджер для общения и сообществ': 'TarnVeil — messaging and communities in one place',
  'Личные и групповые сообщения, обсуждения, голосовые комнаты и видеозвонки в одном приложении.':
    'Direct and group messages, discussions, voice rooms, and video calls in one app.',
  'Подробнее о возможностях TarnVeil →': 'Explore TarnVeil features →',
  'Заглянуть как гость — без регистрации': 'Continue as a guest — no sign-up',
  'Веб-версия, приложения для Windows и Android': 'Web, Windows, and Android apps',
  'Войти': 'Sign in',
  'Зарегистрироваться': 'Create account',
  'Нет аккаунта? Создать': 'Create an account',
  'Уже есть аккаунт? Войти': 'Already have an account? Sign in',
  'Скачать приложение для Windows': 'Download for Windows',
  'Скачать приложение для Android': 'Download for Android',
  'например, alex': 'e.g. alex',
  'Поиск по людям и сообществам': 'Search people and communities',
  'Введите хотя бы 2 символа для поиска по всей истории': 'Enter at least 2 characters to search all messages',
  'Выйти': 'Log out',
  'Версия для компьютера': 'Desktop app',
  'Windows · установщик': 'Windows · installer',
  'Мобильная версия': 'Mobile app',
  'Ник для отображения (необязательно)': 'Display name (optional)',
  'Логин (для входа)': 'Username (for signing in)',
  'Имя пользователя': 'Username',
  'Умное': 'Smart',
  'Обычное': 'Standard',
  'Сильное': 'Strong',
  // Машинный каталог прочитал «перевод» как денежный: «The transfer is counted on the
  // device itself». Ровно тот случай, ради которого этот слой и заведён.
  'Перевод сообщений': 'Message translation',
  'Перевод считается на самом устройстве — текст переписки никуда не отправляется. Для каждой пары языков браузер один раз скачивает модель: при первом таком сообщении под ним появится кнопка «Перевести». Ваши собственные сообщения остаются как написаны: их переводит у себя тот, кто читает.':
    'Translation runs on your device — the text of your conversations is never sent anywhere. Each language pair downloads a model once: the first message in a new language shows a “Translate” button. Your own messages stay exactly as you wrote them: whoever reads them translates them on their side.',
  'Как язык интерфейса': 'Same as interface',
  'Сообщения на других языках показываются на вашем; оригинал открывается по клику':
    'Messages in other languages are shown in yours; tap to see the original',
}

// Dynamic greetings are rendered as one text node on the compact home screen.
// Keep the user name as a placeholder so only product copy is translated.
const reviewedTemplateEnglish: Record<string, string> = {
  'Доброй ночи, {0}': 'Good night, {0}',
  'Доброе утро, {0}': 'Good morning, {0}',
  'Добрый день, {0}': 'Good afternoon, {0}',
  'Добрый вечер, {0}': 'Good evening, {0}',
  // Отказы по частоте приходят С СЕРВЕРА, а каталог собирается по исходникам клиента —
  // сюда они не попадают и без этих строк остались бы русскими у англоязычного читателя.
  // Единицу времени держим ВНЕ подстановки, иначе внутри неё осталось бы «сек».
  'Слишком часто. Подождите {0} с и попробуйте снова': 'Too often. Wait {0}s and try again',
  'Слишком много попыток подряд. Подождите {0} сек и попробуйте снова':
    'Too many attempts in a row. Wait {0} sec and try again',
  'Слишком много попыток подряд. Подождите {0} мин и попробуйте снова':
    'Too many attempts in a row. Wait {0} min and try again',
}

const translations = { ...english, ...reviewedEnglish, ...reviewedTemplateEnglish }

function canonicalize(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface TemplateTranslation {
  pattern: RegExp
  replacement: string
  captureForPlaceholder: Map<number, number>
}

const templateTranslations: TemplateTranslation[] = Object.entries(translations)
  .filter(([source, target]) => /\{\d+\}/.test(source) && /\{\d+\}/.test(target))
  .map(([source, replacement]) => {
    const captureForPlaceholder = new Map<number, number>()
    let capture = 0
    let cursor = 0
    let pattern = '^'
    for (const match of source.matchAll(/\{(\d+)\}/g)) {
      pattern += escapeRegExp(source.slice(cursor, match.index)) + '(.*?)'
      capture += 1
      captureForPlaceholder.set(Number(match[1]), capture)
      cursor = (match.index ?? 0) + match[0].length
    }
    pattern += `${escapeRegExp(source.slice(cursor))}$`
    return { pattern: new RegExp(pattern, 'u'), replacement, captureForPlaceholder }
  })
  .sort((a, b) => b.pattern.source.length - a.pattern.source.length)

const monthNames: Record<string, string> = {
  января: 'January', янв: 'January',
  февраля: 'February', февр: 'February',
  марта: 'March', мар: 'March',
  апреля: 'April', апр: 'April',
  мая: 'May',
  июня: 'June', июн: 'June',
  июля: 'July', июл: 'July',
  августа: 'August', авг: 'August',
  сентября: 'September', сент: 'September',
  октября: 'October', окт: 'October',
  ноября: 'November', нояб: 'November',
  декабря: 'December', дек: 'December',
}

const russianDate = /(\d{1,2})\s+(января|янв\.|февраля|февр\.|марта|мар\.|апреля|апр\.|мая|июня|июн\.|июля|июл\.|августа|авг\.|сентября|сент\.|октября|окт\.|ноября|нояб\.|декабря|дек\.)(?:\s+(\d{4})\s*г\.?)?/giu

function translateDateFragments(value: string) {
  return value.replace(russianDate, (_match, day: string, rawMonth: string, year?: string) => {
    const month = monthNames[rawMonth.toLocaleLowerCase('ru-RU').replace(/\.$/, '')]
    return `${month} ${day}${year ? `, ${year}` : ''}`
  })
}

const dateWords: Array<[RegExp, string]> = [
  [/(?<!\p{L})сегодня(?!\p{L})/giu, 'today'],
  [/(?<!\p{L})вчера(?!\p{L})/giu, 'yesterday'],
  [/(?<!\p{L})только что(?!\p{L})/giu, 'just now'],
  [/^был\(а\)\s+/iu, 'last seen '],
]

function translateCanonical(source: string): string | null {
  const exact = translations[source]
  if (exact) return exact

  for (const template of templateTranslations) {
    const match = source.match(template.pattern)
    if (!match) continue
    const replaced = template.replacement.replace(/\{(\d+)\}/g, (placeholder, index) => {
      const capture = template.captureForPlaceholder.get(Number(index))
      return capture ? match[capture] : placeholder
    })
    return translateDateFragments(replaced)
  }

  let translated = translateDateFragments(source)
  for (const [pattern, replacement] of dateWords) translated = translated.replace(pattern, replacement)
  return translated === source ? null : translated
}

export function translateRussian(value: string): string {
  if (!CYRILLIC.test(value)) return value
  const canonical = canonicalize(value)
  if (!canonical) return value
  const translated = translateCanonical(canonical)
  if (!translated) return value
  const leading = value.match(/^\s*/)?.[0] ?? ''
  const trailing = value.match(/\s*$/)?.[0] ?? ''
  return `${leading}${translated}${trailing}`
}

// Whether the browser is set up in Russian at all. The language list is the only
// signal used here: it is what the person chose themselves, it needs no request and
// no location data, and unlike a country lookup it keeps a Russian speaker abroad on
// Russian - which is almost always what they want.
function browserPrefersRussian(): boolean {
  if (typeof navigator === 'undefined') return true
  const tags = navigator.languages?.length ? [...navigator.languages] : [navigator.language]
  // Matches ru and ru-RU without catching unrelated tags that merely start with those
  // letters, such as rue (Rusyn).
  return tags.some((tag) => /^ru\b/i.test(tag ?? ''))
}

function readInitialLanguage(): AppLanguage {
  try {
    const requested = new URLSearchParams(window.location.search).get('lang')
    if (requested === 'ru' || requested === 'en') return requested
    const saved = localStorage.getItem(STORAGE_KEY)
    // An explicit choice outranks the browser: someone who switched to Russian on an
    // English system meant it, and must not be switched back on the next visit.
    if (saved === 'en' || saved === 'ru') return saved
    // Keep the public landing language stable; explicit choices and signed-in UI win.
    const landing = document.documentElement.dataset.publicLanguage
    if (!localStorage.getItem('token') && (landing === 'ru' || landing === 'en')) return landing
  } catch {
    // Private mode without storage: fall through to the browser languages.
  }
  return browserPrefersRussian() ? 'ru' : 'en'
}

let originalDocumentBaseTitle: string | null = null

function currentDocumentLanguage(): AppLanguage {
  if (typeof document === 'undefined') return readInitialLanguage()
  return document.documentElement.lang === 'en' ? 'en' : 'ru'
}

export function getAppLanguage() {
  return currentDocumentLanguage()
}

export function getAppLocale() {
  return currentDocumentLanguage() === 'en' ? 'en-US' : 'ru-RU'
}

// The privacy policy is a static page outside React, so the interface translator never
// reaches it - each language has its own file, and the caller picks by current language.
export function privacyPolicyPath(language: AppLanguage = currentDocumentLanguage()): string {
  return language === 'en' ? '/en/privacy.html' : '/privacy.html'
}

export function translateForCurrentLanguage(value: string) {
  const language = currentDocumentLanguage()
  return language === 'en' ? translateRussian(value) : value
}

const originalText = new WeakMap<Text, string>()
const originalAttributes = new WeakMap<Element, Map<string, string>>()

function isUserContent(element: Element | null) {
  return Boolean(element?.closest(USER_CONTENT_SELECTOR))
}

function localizeTextNode(node: Text, language: AppLanguage) {
  if (isUserContent(node.parentElement)) return
  if (language === 'ru') {
    const original = originalText.get(node)
    if (original !== undefined && node.data !== original) node.data = original
    return
  }
  if (!CYRILLIC.test(node.data)) return
  const translated = translateRussian(node.data)
  if (translated === node.data) return
  originalText.set(node, node.data)
  node.data = translated
}

function localizeElement(element: Element, language: AppLanguage) {
  if (isUserContent(element)) return
  for (const attribute of TRANSLATABLE_ATTRIBUTES) {
    const current = element.getAttribute(attribute)
    if (language === 'ru') {
      const original = originalAttributes.get(element)?.get(attribute)
      if (original !== undefined && current !== original) element.setAttribute(attribute, original)
      continue
    }
    if (!current || !CYRILLIC.test(current)) continue
    const translated = translateRussian(current)
    if (translated === current) continue
    let originals = originalAttributes.get(element)
    if (!originals) {
      originals = new Map()
      originalAttributes.set(element, originals)
    }
    originals.set(attribute, current)
    element.setAttribute(attribute, translated)
  }
}

function localizeTree(root: Node, language: AppLanguage) {
  if (root.nodeType === Node.TEXT_NODE) {
    localizeTextNode(root as Text, language)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
  if (root instanceof Element) localizeElement(root, language)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) localizeTextNode(node as Text, language)
    else localizeElement(node as Element, language)
    node = walker.nextNode()
  }
}

interface LanguageContextValue {
  language: AppLanguage
  setLanguage: (language: AppLanguage) => void
  toggleLanguage: () => void
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'ru',
  setLanguage: () => {},
  toggleLanguage: () => {},
})

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<AppLanguage>(readInitialLanguage)

  const setLanguage = useCallback((next: AppLanguage) => {
    document.documentElement.lang = next
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Storage can be unavailable in a locked-down browser; the current tab still switches.
    }
    setLanguageState(next)
  }, [])

  const toggleLanguage = useCallback(() => {
    setLanguage(language === 'ru' ? 'en' : 'ru')
  }, [language, setLanguage])

  useEffect(() => {
    document.documentElement.lang = language
    const unreadPrefix = document.title.match(/^\(\d+\+?\)\s*/)?.[0] ?? ''
    const baseTitle = document.title.slice(unreadPrefix.length)
    if (language === 'en') {
      if (CYRILLIC.test(baseTitle)) originalDocumentBaseTitle = baseTitle
      document.title = `${unreadPrefix}${translateRussian(baseTitle)}`
    } else if (originalDocumentBaseTitle) {
      document.title = `${unreadPrefix}${originalDocumentBaseTitle}`
    }
    // Modal windows and floating menus are rendered into document.body through
    // React portals, outside #root. Observing the whole body keeps those parts
    // of the interface in sync with the selected language as well.
    const root = document.body
    if (!root) return

    localizeTree(root, language)
    if (language === 'ru') return

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') localizeTextNode(mutation.target as Text, language)
        else if (mutation.type === 'attributes') localizeElement(mutation.target as Element, language)
        else mutation.addedNodes.forEach((node) => localizeTree(node, language))
      }
    })
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRIBUTES],
    })
    return () => observer.disconnect()
  }, [language])

  useEffect(() => {
    const originalAlert = window.alert
    const originalConfirm = window.confirm
    const originalPrompt = window.prompt
    window.alert = (message) => originalAlert.call(window, language === 'en' ? translateRussian(String(message)) : message)
    window.confirm = (message) => originalConfirm.call(window, language === 'en' ? translateRussian(String(message)) : message)
    window.prompt = (message, defaultValue) =>
      originalPrompt.call(window, language === 'en' ? translateRussian(String(message)) : message, defaultValue)
    return () => {
      window.alert = originalAlert
      window.confirm = originalConfirm
      window.prompt = originalPrompt
    }
  }, [language])

  const value = useMemo(() => ({ language, setLanguage, toggleLanguage }), [language, setLanguage, toggleLanguage])
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

export function useLanguage() {
  return useContext(LanguageContext)
}
