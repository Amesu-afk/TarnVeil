// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LanguageProvider } from './LanguageProvider'
import { TranslationProvider } from './TranslationProvider'
import { useTranslationSettings } from './translation'

// Перевод обязан быть включён у того, кто ничего не настраивал: выключенный по умолчанию,
// он не решал задачу, ради которой сделан — человек в сообществе с чужим языком не видел
// ни перевода, ни намёка на него. При этом ЯВНОЕ выключение обязано переживать перезагрузку.

const ENABLED_KEY = 'tarnveil-translate-enabled'

function Probe() {
  const { enabled, setEnabled } = useTranslationSettings()
  return (
    <>
      <span data-testid="state">{enabled ? 'вкл' : 'выкл'}</span>
      <button onClick={() => setEnabled(false)}>выключить</button>
      <button onClick={() => setEnabled(true)}>включить</button>
    </>
  )
}

function mount() {
  render(
    <LanguageProvider>
      <TranslationProvider>
        <Probe />
      </TranslationProvider>
    </LanguageProvider>
  )
}

const state = () => screen.getByTestId('state').textContent

describe('TranslationProvider: настройка перевода', () => {
  beforeEach(() => {
    localStorage.clear()
    // В jsdom встроенного переводчика нет, а провайдер гасит настройку без поддержки.
    // Подменяем ровно те два глобала, наличие которых он и проверяет.
    ;(globalThis as Record<string, unknown>).Translator = {}
    ;(globalThis as Record<string, unknown>).LanguageDetector = {}
  })

  afterEach(() => {
    cleanup()
    delete (globalThis as Record<string, unknown>).Translator
    delete (globalThis as Record<string, unknown>).LanguageDetector
    localStorage.clear()
  })

  it('включён у того, кто ничего не выбирал', () => {
    mount()
    expect(state()).toBe('вкл')
  })

  it('уважает явное выключение', () => {
    localStorage.setItem(ENABLED_KEY, '0')
    mount()
    expect(state()).toBe('выкл')
  })

  it('пустое хранилище — это не «выключено»', () => {
    // Прежнее поведение: включённым считалось только '1', поэтому и '' и мусор
    // означали «выключено». Теперь наоборот: выключает только явный '0'.
    localStorage.setItem(ENABLED_KEY, '')
    mount()
    expect(state()).toBe('вкл')
  })

  it('выключение переживает перезагрузку, включение обратно — тоже', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByText('выключить'))
    expect(state()).toBe('выкл')
    expect(localStorage.getItem(ENABLED_KEY)).toBe('0')

    cleanup()
    mount()
    expect(state()).toBe('выкл')

    await user.click(screen.getByText('включить'))
    cleanup()
    mount()
    expect(state()).toBe('вкл')
  })

  it('без встроенного переводчика настройка ничего не значит', () => {
    delete (globalThis as Record<string, unknown>).Translator
    mount()
    expect(state()).toBe('выкл')
  })
})
