import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { deviceTranslationSupported } from '../lib/translate/engine'
import { useLanguage } from './LanguageProvider'
import { TranslationContext, type TranslationContextValue } from './translation'

// Настройки перевода сообщений. Сам перевод и хуки живут в ./translation —
// здесь только компонент.

const ENABLED_KEY = 'tarnveil-translate-enabled'
const TARGET_KEY = 'tarnveil-translate-target'

// По умолчанию ВКЛЮЧЕНО. Выключенным по умолчанию перевод не решал задачу, ради которой
// сделан: человек заходит в сообщество, видит чужой язык и не видит ни перевода, ни
// намёка на него — настройку ведь надо сначала найти. Цены за это нет: перевод считается
// на устройстве, наружу ничего не уходит, а модель всё равно качается только по кнопке.
// Явный отказ уважаем: '0' в хранилище — это осознанное «выключить», а не пустое место.
function readEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== '0'
  } catch {
    // Хранилище недоступно (приватный режим) — ведём себя как при первом запуске.
    return true
  }
}

function readTarget(): string | null {
  try {
    return localStorage.getItem(TARGET_KEY)
  } catch {
    return null
  }
}

export function TranslationProvider({ children }: { children: ReactNode }) {
  const { language } = useLanguage()
  const [enabled, setEnabledState] = useState<boolean>(readEnabled)
  const [targetOverride, setTargetOverrideState] = useState<string | null>(readTarget)
  // Поддержку считаем один раз: набор глобальных объектов за время сессии не меняется.
  const supported = useMemo(() => deviceTranslationSupported(), [])

  const setEnabled = useCallback((value: boolean) => {
    setEnabledState(value)
    try {
      localStorage.setItem(ENABLED_KEY, value ? '1' : '0')
    } catch {
      // Приватный режим/заблокированное хранилище — в текущей вкладке всё равно работает
    }
  }, [])

  const setTargetOverride = useCallback((value: string | null) => {
    setTargetOverrideState(value)
    try {
      if (value) localStorage.setItem(TARGET_KEY, value)
      else localStorage.removeItem(TARGET_KEY)
    } catch {
      // см. выше
    }
  }, [])

  const value = useMemo<TranslationContextValue>(
    () => ({
      supported,
      // Без встроенного переводчика включённая настройка ничего не значит — гасим её
      // здесь, чтобы ни один потребитель не пытался переводить впустую.
      enabled: enabled && supported,
      setEnabled,
      target: targetOverride ?? language,
      targetOverride,
      setTargetOverride,
    }),
    [supported, enabled, setEnabled, targetOverride, language, setTargetOverride]
  )

  return <TranslationContext.Provider value={value}>{children}</TranslationContext.Provider>
}
