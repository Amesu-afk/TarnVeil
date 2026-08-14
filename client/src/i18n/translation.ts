import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  baseLanguage,
  detectLanguage,
  pairAvailability,
  prepareTranslator,
  translateMessage,
} from '../lib/translate/engine'
import { isTranslatable } from '../lib/translate/segments'
import { looksTransliterated } from '../lib/translate/translit'

// Перевод ВХОДЯЩИХ сообщений на язык читателя: контекст и хуки.
//
// Почему на приёме, а не на отправке: отправитель не знает, кто и на каком языке
// прочитает — в групповом диалоге читателей может быть пятеро с тремя языками.
// Перевод на отправке ещё и подменял бы оригинал, а его надо сохранять: машинному
// переводу нужно уметь не верить. Поэтому каждый переводит входящее себе, оригинал
// остаётся и открывается по клику.
//
// Сам провайдер лежит отдельно (TranslationProvider.tsx): файл с компонентом должен
// экспортировать только компонент, иначе ломается горячая перезагрузка.

export interface TranslationContextValue {
  // Есть ли встроенный переводчик в этом браузере вообще
  supported: boolean
  enabled: boolean
  setEnabled: (value: boolean) => void
  // Язык, на который переводим. По умолчанию следует за языком интерфейса.
  target: string
  // null — «как в интерфейсе»; строка — явно выбранный язык
  targetOverride: string | null
  setTargetOverride: (value: string | null) => void
}

export const TranslationContext = createContext<TranslationContextValue>({
  supported: false,
  enabled: false,
  setEnabled: () => {},
  target: 'ru',
  targetOverride: null,
  setTargetOverride: () => {},
})

export function useTranslationSettings() {
  return useContext(TranslationContext)
}

export type MessageTranslationStatus =
  // переводить нечего или не нужно: выключено, своё сообщение, тот же язык, одни эмодзи
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; text: string; from: string }
  // модель этой пары не скачана — предлагаем кнопкой, скачать без клика браузер не даст
  | { kind: 'offer'; from: string }
  | { kind: 'downloading'; progress: number }
  // notify — жаловаться ли в интерфейсе. Само по себе «не смогли перевести» не новость:
  // пользователь видит оригинал, и подпись об ошибке под каждым сообщением на
  // неподдерживаемом языке — шум. Но если перевод запросили кнопкой, молчать нельзя.
  | { kind: 'failed'; notify?: boolean }

export interface MessageTranslation {
  status: MessageTranslationStatus
  // Что показывать в пузыре прямо сейчас
  shown: string
  showingOriginal: boolean
  toggleOriginal: () => void
  // Скачать модель и перевести. Звать ТОЛЬКО из обработчика клика: браузер требует
  // жест пользователя, из эффекта вызов падает с NotAllowedError.
  download: () => void
}

// Перевод короткой подписи — названия голосовой комнаты и подобного.
//
// Отдельно от useMessageTranslation, потому что подпись живёт не в пузыре: под ней
// негде показать ни строку «Перевод с английского · оригинал», ни кнопку «Перевести».
// Отсюда два отличия:
//
//  1. Модель НЕ докачивается. Кнопки тут нет, а без жеста пользователя браузер качать
//     не даст (NotAllowedError) — переводим только уже скачанной парой, иначе молчим.
//  2. Оригинал возвращается вызывающей стороне отдельно: показать его негде, кроме
//     всплывающей подсказки, а совсем спрятать нельзя — по названию комнаты люди
//     договариваются, и подменять его молча нечестно.
export interface TranslatedName {
  text: string
  original: string
  translated: boolean
}

export function useTranslatedName(name: string): TranslatedName {
  const { enabled, target } = useTranslationSettings()
  const [result, setResult] = useState<{ key: string; text: string } | null>(null)

  const key = `${target} ${name}`
  const idle = !enabled || !name || !isTranslatable(name)

  useEffect(() => {
    if (idle) return
    let cancelled = false
    void (async () => {
      const source = await detectLanguage(name, target)
      if (cancelled || !source || source === baseLanguage(target)) return
      if ((await pairAvailability(source, target)) !== 'available') return
      const translated = await translateMessage(name, target)
      if (cancelled || !translated) return
      // Модель не перевела, а переписала другими буквами («grfytf» → «Грфитф»):
      // оригинал в этом случае полезнее. См. lib/translate/translit.ts.
      if (looksTransliterated(name, translated.text)) return
      setResult({ key, text: translated.text })
    })()
    return () => {
      cancelled = true
    }
  }, [idle, key, name, target])

  const translated = result?.key === key
  return { text: translated ? result.text : name, original: name, translated }
}

// Перевод одного сообщения. own — своё сообщение: его писал сам пользователь,
// переводить себе же обратно бессмысленно.
export function useMessageTranslation(text: string, own: boolean): MessageTranslation {
  const { enabled, target } = useTranslationSettings()
  // В состоянии живёт ТОЛЬКО результат асинхронной работы, и всегда вместе с ключом
  // «текст+язык», для которого он получен. Списки сообщений переиспользуют строки при
  // прокрутке, и без ключа под новым сообщением на мгновение мелькал бы перевод
  // предыдущего. Всё, что выводится синхронно (нечего переводить, «идёт перевод»),
  // считается при отрисовке — иначе это был бы setState прямо в теле эффекта.
  const [result, setResult] = useState<{ key: string; status: MessageTranslationStatus } | null>(null)
  const [originalFor, setOriginalFor] = useState<string | null>(null)

  const key = `${target} ${text}`
  const idle = !enabled || own || !text || !isTranslatable(text)

  const status = useMemo<MessageTranslationStatus>(() => {
    if (idle) return { kind: 'none' }
    return result?.key === key ? result.status : { kind: 'loading' }
  }, [idle, result, key])

  useEffect(() => {
    if (idle) return
    let cancelled = false
    const settle = (next: MessageTranslationStatus) => {
      if (!cancelled) setResult({ key, status: next })
    }
    void (async () => {
      const source = await detectLanguage(text, target)
      if (cancelled) return
      if (!source || source === baseLanguage(target)) {
        settle({ kind: 'none' })
        return
      }
      const availability = await pairAvailability(source, target)
      if (cancelled) return
      if (availability === 'unavailable') {
        settle({ kind: 'failed' })
        return
      }
      if (availability !== 'available') {
        settle({ kind: 'offer', from: source })
        return
      }
      const translated = await translateMessage(text, target)
      settle(
        translated
          ? { kind: 'ready', text: translated.text, from: translated.sourceLanguage }
          : { kind: 'failed' }
      )
    })()
    return () => {
      cancelled = true
    }
  }, [key, idle, text, target])

  const download = useCallback(() => {
    if (status.kind !== 'offer') return
    const source = status.from
    setResult({ key, status: { kind: 'downloading', progress: 0 } })
    void (async () => {
      try {
        await prepareTranslator(source, target, (loaded) =>
          setResult({ key, status: { kind: 'downloading', progress: loaded } })
        )
        const translated = await translateMessage(text, target)
        setResult({
          key,
          status: translated
            ? { kind: 'ready', text: translated.text, from: translated.sourceLanguage }
            : { kind: 'failed', notify: true },
        })
      } catch {
        setResult({ key, status: { kind: 'failed', notify: true } })
      }
    })()
  }, [status, key, target, text])

  // «Показать оригинал» тоже привязан к ключу: у нового сообщения в переиспользованной
  // строке пузырь не должен остаться развёрнутым от предыдущего.
  const showingOriginal = originalFor === key
  const toggleOriginal = useCallback(
    () => setOriginalFor((current) => (current === key ? null : key)),
    [key]
  )

  const shown = status.kind === 'ready' && !showingOriginal ? status.text : text

  return { status, shown, showingOriginal, toggleOriginal, download }
}
