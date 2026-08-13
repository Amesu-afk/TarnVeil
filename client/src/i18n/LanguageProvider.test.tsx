// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import LanguageSwitcher from './LanguageSwitcher'
import { LanguageProvider, translateRussian } from './LanguageProvider'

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
    document.title = 'TarnVeil — мессенджер и сообщества'
  })
  afterEach(() => {
    cleanup()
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
