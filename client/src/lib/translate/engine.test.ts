import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectLanguage, resetTranslationCacheForTests, translateMessage } from './engine'

// Определение языка у коротких реплик.
//
// Всё, что здесь проверяется, вылезло на живой модели в Chrome: определитель уверен в
// коротком слове куда меньше, чем кажется («test» — 0.27), и сообщения, из которых чат
// в основном и состоит, оставались без перевода молча. Цифры уверенности в подставном
// определителе — настоящие, снятые в браузере.

type Guess = { detectedLanguage: string; confidence: number }

let guesses: Guess[] = []
let detectorFails = false
let detectorCalls = 0

function installFakeEngine() {
  Object.assign(globalThis, {
    Translator: {
      availability: async () => 'available',
      create: async () => ({ translate: async (text: string) => `TR(${text.trim()})` }),
    },
    LanguageDetector: {
      availability: async () => 'available',
      create: async () => {
        detectorCalls++
        if (detectorFails) throw new Error('модель не поднялась')
        return { detect: async () => guesses }
      },
    },
  })
}

describe('detectLanguage', () => {
  beforeEach(() => {
    guesses = []
    detectorFails = false
    detectorCalls = 0
    resetTranslationCacheForTests()
    installFakeEngine()
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).Translator
    delete (globalThis as Record<string, unknown>).LanguageDetector
  })

  it('верит уверенной догадке', async () => {
    guesses = [{ detectedLanguage: 'en', confidence: 1 }]
    expect(await detectLanguage('how are you doing today', 'ru')).toBe('en')
  })

  it('берёт неуверенную догадку, если письменность не как у читателя', async () => {
    // «test» — ровно тот случай, ради которого всё это: 0.27 при пороге 0.5.
    guesses = [
      { detectedLanguage: 'en', confidence: 0.27 },
      { detectedLanguage: 'nl', confidence: 0.13 },
    ]
    expect(await detectLanguage('test', 'ru')).toBe('en')
  })

  it('не гадает по неуверенной догадке на письменности читателя', async () => {
    // «да» определитель читает как сербский с уверенностью 0.38. Перевести русское
    // слово с сербского — хуже, чем не перевести вовсе.
    guesses = [
      { detectedLanguage: 'sr', confidence: 0.38 },
      { detectedLanguage: 'ru', confidence: 0.2 },
    ]
    expect(await detectLanguage('да', 'ru')).toBeNull()
  })

  it('пропускает кандидата, чья письменность не совпала с текстом', async () => {
    // «wtf» лидером даёт ar-Latn: арабский, записанный латиницей. Взять его — значит
    // переводить английское словечко с арабского.
    guesses = [
      { detectedLanguage: 'ar-Latn', confidence: 0.36 },
      { detectedLanguage: 'en', confidence: 0.21 },
    ]
    expect(await detectLanguage('wtf', 'ru')).toBe('en')
  })

  it('не выдаёт язык читателя за источник', async () => {
    // Английского читателя определитель на кириллице тоже путает. Взять «en» — значит
    // отправить текст переводиться с английского на английский.
    guesses = [
      { detectedLanguage: 'en', confidence: 0.3 },
      { detectedLanguage: 'ru', confidence: 0.25 },
    ]
    expect(await detectLanguage('привет', 'en')).toBe('ru')
  })

  it('шум ниже слабого порога догадкой не считает', async () => {
    guesses = [
      { detectedLanguage: 'und', confidence: 0.0 },
      { detectedLanguage: 'no', confidence: 0.02 },
    ]
    expect(await detectLanguage('hm', 'ru')).toBeNull()
  })

  it('осечку определителя не запоминает и пробует снова', async () => {
    detectorFails = true
    guesses = [{ detectedLanguage: 'en', confidence: 1 }]
    expect(await detectLanguage('hello there', 'ru')).toBeNull()

    detectorFails = false
    expect(await detectLanguage('hello there', 'ru')).toBe('en')
    expect(detectorCalls).toBe(2)
  })

  it('переводит короткое слово целиком, а не только числом уверенности', async () => {
    guesses = [{ detectedLanguage: 'en', confidence: 0.27 }]
    expect(await translateMessage('test', 'ru')).toEqual({ text: 'TR(test)', sourceLanguage: 'en' })
  })
})
