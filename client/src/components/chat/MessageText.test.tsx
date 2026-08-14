// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MessageText from './MessageText'
import { LanguageProvider } from '../../i18n/LanguageProvider'
import { TranslationProvider } from '../../i18n/TranslationProvider'
import { resetTranslationCacheForTests } from '../../lib/translate/engine'

// Подставной встроенный переводчик. Настоящий требует Chrome со скачанной моделью, а
// проверять надо не качество перевода, а поведение вокруг него: что не переводим своё,
// что не трогаем текст на том же языке и что докачку предлагаем кнопкой, а не молча.
const availability = new Map<string, string>()

function installFakeEngine() {
  Object.assign(globalThis, {
    Translator: {
      availability: async ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) =>
        availability.get(`${sourceLanguage}>${targetLanguage}`) ?? 'available',
      create: async ({
        sourceLanguage,
        targetLanguage,
        monitor,
      }: {
        sourceLanguage: string
        targetLanguage: string
        monitor?: (m: { addEventListener: (type: string, cb: (e: { loaded: number }) => void) => void }) => void
      }) => {
        const key = `${sourceLanguage}>${targetLanguage}`
        if (availability.get(key) === 'downloadable') {
          monitor?.({ addEventListener: (_type, cb) => cb({ loaded: 1 }) })
          availability.set(key, 'available')
        }
        // Настоящая модель ОБРЕЗАЕТ пробелы по краям куска — из-за этого текст вокруг
        // упоминаний и ссылок слипался. Подставная обязана вести себя так же, иначе
        // тест зелёный, а в чате «Look<@u1>right here».
        return { translate: async (text: string) => `TR(${text.trim()})` }
      },
    },
    LanguageDetector: {
      availability: async () => 'available',
      // Кириллица → русский, иначе английский: этого хватает, чтобы гонять обе стороны.
      create: async () => ({
        detect: async (text: string) => [
          { detectedLanguage: /[а-яё]/i.test(text) ? 'ru' : 'en', confidence: 0.99 },
        ],
      }),
    },
  })
}

function Fixture({ text, own = false }: { text: string; own?: boolean }) {
  return (
    <LanguageProvider>
      <TranslationProvider>
        <MessageText text={text} own={own} render={(value) => <>{value}</>} />
      </TranslationProvider>
    </LanguageProvider>
  )
}

describe('MessageText', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tarnveil-translate-enabled', '1')
    availability.clear()
    resetTranslationCacheForTests()
    installFakeEngine()
  })

  afterEach(() => {
    cleanup()
    delete (globalThis as Record<string, unknown>).Translator
    delete (globalThis as Record<string, unknown>).LanguageDetector
  })

  it('переводит входящее сообщение на язык интерфейса', async () => {
    render(<Fixture text="hello there" />)
    expect(await screen.findByText('TR(hello there)')).toBeTruthy()
    expect(screen.getByRole('button').textContent).toContain('Перевод с английского')
  })

  it('по клику показывает оригинал и возвращает перевод обратно', async () => {
    render(<Fixture text="hello there" />)
    const toggle = await screen.findByRole('button')
    await userEvent.click(toggle)
    expect(await screen.findByText('hello there')).toBeTruthy()
    expect(screen.getByRole('button').textContent).toContain('показать перевод')
    await userEvent.click(screen.getByRole('button'))
    expect(await screen.findByText('TR(hello there)')).toBeTruthy()
  })

  it('своё сообщение не переводит', async () => {
    render(<Fixture text="hello there" own />)
    expect(await screen.findByText('hello there')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  })

  it('не трогает сообщение на языке читателя', async () => {
    render(<Fixture text="привет, как дела" />)
    expect(await screen.findByText('привет, как дела')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  })

  it('при выключенной настройке показывает оригинал', async () => {
    localStorage.setItem('tarnveil-translate-enabled', '0')
    render(<Fixture text="hello there" />)
    expect(await screen.findByText('hello there')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  })

  it('нескачанную модель предлагает кнопкой, а не качает молча', async () => {
    availability.set('en>ru', 'downloadable')
    render(<Fixture text="hello there" />)
    const offer = await screen.findByRole('button')
    expect(offer.textContent).toBe('Перевести')
    // Текст до нажатия — оригинал: докачка требует жеста пользователя.
    expect(screen.getByText('hello there')).toBeTruthy()
    await userEvent.click(offer)
    expect(await screen.findByText('TR(hello there)')).toBeTruthy()
  })

  it('оставляет упоминания и ссылки нетронутыми, переводя фразу целиком', async () => {
    render(<Fixture text="look <@u1> at https://example.com now" />)
    // Фраза уходит в модель одним куском (упоминание и ссылка — под плейсхолдерами),
    // поэтому у модели есть контекст, а служебное возвращается на свои места.
    expect(await screen.findByText('TR(look <@u1> at https://example.com now)')).toBeTruthy()
  })

  it('переводит построчно, не схлопывая сообщение в одну строку', async () => {
    render(<Fixture text={'first line\nsecond line'} />)
    // Настоящая модель склеивает строки («Первая строка Вторая линия»), поэтому строки
    // переводятся по одной и собираются обратно.
    expect(await screen.findByText('TR(first line) TR(second line)')).toBeTruthy()
  })

  it('сообщение из одних эмодзи не переводит', async () => {
    render(<Fixture text="👋" />)
    expect(await screen.findByText('👋')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  })
})
