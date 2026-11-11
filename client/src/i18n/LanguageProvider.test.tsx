// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import LanguageSwitcher from './LanguageSwitcher'
import { LanguageProvider, privacyPolicyPath, translateRussian } from './LanguageProvider'

// Без сохранённого выбора язык берётся из браузера, а в jsdom он английский. Тесты про
// переключение стартуют с русского интерфейса, поэтому список языков задаётся явно.
function setBrowserLanguages(...tags: string[]) {
  Object.defineProperty(navigator, 'languages', { value: tags, configurable: true })
  Object.defineProperty(navigator, 'language', { value: tags[0], configurable: true })
}

function Fixture() {
  return (
    <LanguageProvider>
      <LanguageSwitcher />
      <div title="Настройки">
        <span>Главная</span>
        <span>3 участников</span>
        <input aria-label="Поиск" placeholder="Поиск" />
        <span data-i18n-skip>Главная</span>
      </div>
    </LanguageProvider>
  )
}

function PortalFixture() {
  return createPortal(
    <section role="dialog">
      <h2>Настройки</h2>
      <button type="button" title="Закрыть">Закрыть</button>
    </section>,
    document.body,
  )
}

describe('LanguageProvider', () => {
  beforeEach(() => {
    localStorage.clear()
    delete document.documentElement.dataset.publicLanguage
    history.replaceState(null, "", "/")
    setBrowserLanguages('ru-RU', 'ru')
    document.title = 'TarnVeil — мессенджер и сообщества'
  })
  afterEach(() => {
    cleanup()
    delete document.documentElement.dataset.publicLanguage
    history.replaceState(null, "", "/")
    document.getElementById('root')?.remove()
  })

  it('switches the interface to English, persists the choice, and preserves user content', async () => {
    const user = userEvent.setup()
    const { container } = render(<Fixture />)

    await user.click(screen.getByRole('button', { name: 'Английский язык' }))

    await waitFor(() => expect(screen.getByText('Home')).toBeTruthy())
    expect(screen.getByText('3 participants')).toBeTruthy()
    expect(screen.getByPlaceholderText('Search')).toBeTruthy()
    expect(container.querySelector('[title="Settings"]')).toBeTruthy()
    expect(screen.getByText('Главная').getAttribute('data-i18n-skip')).not.toBeNull()
    expect(document.documentElement.lang).toBe('en')
    expect(document.title).toBe('TarnVeil — Messenger and Communities')
    expect(localStorage.getItem('tarnveil-language')).toBe('en')

    document.title = '(5) TarnVeil — Messenger and Communities'
    await user.click(screen.getByRole('button', { name: 'Russian' }))
    await waitFor(() => expect(screen.getAllByText('Главная')).toHaveLength(2))
    expect(document.documentElement.lang).toBe('ru')
    expect(document.title).toBe('(5) TarnVeil — мессенджер и сообщества')
  })

  it('uses template translations for dynamic labels', () => {
    expect(translateRussian('Доброй ночи, гость-q5wyqt')).toBe('Good night, гость-q5wyqt')
    expect(translateRussian('Иван и Анна печатают…')).toBe('Иван and Анна are typing...')
    expect(translateRussian('· до 11 августа 2026 г.')).toBe('· to August 11, 2026')
    expect(translateRussian('был(а) 11 авг.')).toBe('last seen August 11')
  })

  // Отказы по частоте приходят с сервера, минуя каталог, собранный по исходникам
  // клиента. Без разбора шаблона англоязычный читатель увидел бы русскую строку —
  // причём ровно в тот момент, когда ему нужно понять, что делать дальше.
  it('translates rate-limit refusals that arrive from the server', () => {
    expect(translateRussian('Слишком часто. Подождите 3 с и попробуйте снова')).toBe(
      'Too often. Wait 3s and try again'
    )
    expect(translateRussian('Слишком много попыток подряд. Подождите 42 сек и попробуйте снова')).toBe(
      'Too many attempts in a row. Wait 42 sec and try again'
    )
    expect(translateRussian('Слишком много попыток подряд. Подождите 5 мин и попробуйте снова')).toBe(
      'Too many attempts in a row. Wait 5 min and try again'
    )
  })

  it('opens in English for a browser with no Russian in its language list', async () => {
    setBrowserLanguages('de-DE', 'en-US')
    render(<Fixture />)
    await waitFor(() => expect(screen.getByText('Home')).toBeTruthy())
    expect(document.documentElement.lang).toBe('en')
  })

  it('stays Russian when Russian is listed second', async () => {
    setBrowserLanguages('en-US', 'ru-RU')
    render(<Fixture />)
    await waitFor(() => expect(screen.getAllByText('Главная').length).toBeGreaterThan(0))
    expect(document.documentElement.lang).toBe('ru')
  })

  it('keeps an explicit Russian choice on an English browser', async () => {
    setBrowserLanguages('en-US')
    localStorage.setItem('tarnveil-language', 'ru')
    render(<Fixture />)
    await waitFor(() => expect(screen.getAllByText('Главная').length).toBeGreaterThan(0))
    expect(document.documentElement.lang).toBe('ru')
  })

  it('keeps the Russian public landing stable on an English browser', async () => {
    setBrowserLanguages('en-US')
    document.documentElement.dataset.publicLanguage = 'ru'
    render(<Fixture />)
    await waitFor(() => expect(document.documentElement.lang).toBe('ru'))
    expect(screen.getAllByText('Главная').length).toBeGreaterThan(0)
  })

  it('honors an English landing link before the saved language', async () => {
    document.documentElement.dataset.publicLanguage = 'ru'
    localStorage.setItem('tarnveil-language', 'ru')
    history.replaceState(null, '', '/?lang=en&source=en-home')
    render(<Fixture />)
    await waitFor(() => expect(screen.getByText('Home')).toBeTruthy())
  })

  it('preserves browser language detection in an authenticated app', async () => {
    setBrowserLanguages('en-US')
    document.documentElement.dataset.publicLanguage = 'ru'
    localStorage.setItem('token', 'test-session')
    render(<Fixture />)
    await waitFor(() => expect(screen.getByText('Home')).toBeTruthy())
  })

  it('points at the language-matched copy of the privacy policy', () => {
    expect(privacyPolicyPath('ru')).toBe('/privacy.html')
    expect(privacyPolicyPath('en')).toBe('/en/privacy.html')
  })

  it('applies a saved English preference on first render', async () => {
    localStorage.setItem('tarnveil-language', 'en')
    render(<Fixture />)
    await waitFor(() => expect(screen.getByText('Home')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'English' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('translates settings rendered through a portal outside the React root', async () => {
    localStorage.setItem('tarnveil-language', 'en')
    const root = document.createElement('div')
    root.id = 'root'
    document.body.appendChild(root)

    render(
      <LanguageProvider>
        <PortalFixture />
      </LanguageProvider>,
      { container: root },
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Close' }).getAttribute('title')).toBe('Close')
  })
})
