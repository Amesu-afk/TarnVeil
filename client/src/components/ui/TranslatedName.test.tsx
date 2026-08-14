// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import TranslatedName from './TranslatedName'
import { LanguageProvider } from '../../i18n/LanguageProvider'
import { TranslationProvider } from '../../i18n/TranslationProvider'
import { resetTranslationCacheForTests } from '../../lib/translate/engine'

// Подставной переводчик: см. MessageText.test.tsx. Здесь важно ещё и то, ЧЕГО он не
// делает — модель не должна качаться, кнопки-то рядом с названием комнаты нет.
const availability = new Map<string, string>()
let created = 0

function installFakeEngine() {
  Object.assign(globalThis, {
    Translator: {
      availability: async ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) =>
        availability.get(`${sourceLanguage}>${targetLanguage}`) ?? 'available',
      create: async () => {
        created++
        return { translate: async (text: string) => `TR(${text.trim()})` }
      },
    },
    LanguageDetector: {
      availability: async () => 'available',
      create: async () => ({
        detect: async (text: string) => [
          { detectedLanguage: /[а-яё]/i.test(text) ? 'ru' : 'en', confidence: 0.99 },
        ],
      }),
    },
  })
}

function Fixture({ name }: { name: string }) {
  return (
    <LanguageProvider>
      <TranslationProvider>
        <TranslatedName name={name} />
      </TranslationProvider>
    </LanguageProvider>
  )
}

describe('TranslatedName', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tarnveil-translate-enabled', '1')
    availability.clear()
    created = 0
    resetTranslationCacheForTests()
    installFakeEngine()
  })

  afterEach(() => {
    cleanup()
    delete (globalThis as Record<string, unknown>).Translator
    delete (globalThis as Record<string, unknown>).LanguageDetector
  })

  it('переводит название комнаты на язык читателя', async () => {
    render(<Fixture name="Game night" />)
    expect(await screen.findByText('TR(Game night)')).toBeTruthy()
  })

  it('оригинал показывает подсказкой — по названию комнаты договариваются', async () => {
    render(<Fixture name="Game night" />)
    const node = await screen.findByText('TR(Game night)')
    expect(node.getAttribute('title')).toBe('Game night')
  })

  it('название на языке читателя не трогает и подсказку не вешает', async () => {
    render(<Fixture name="Общая" />)
    const node = await screen.findByText('Общая')
    await waitFor(() => expect(node.getAttribute('title')).toBeNull())
  })

  it('нескачанную модель молча не качает — жеста пользователя тут взять негде', async () => {
    availability.set('en>ru', 'downloadable')
    render(<Fixture name="Game night" />)
    expect(await screen.findByText('Game night')).toBeTruthy()
    await waitFor(() => expect(created).toBe(0))
  })

  it('при выключенной настройке оставляет как есть', async () => {
    localStorage.setItem('tarnveil-translate-enabled', '0')
    render(<Fixture name="Game night" />)
    expect(await screen.findByText('Game night')).toBeTruthy()
    await waitFor(() => expect(created).toBe(0))
  })
})
