// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LanguageProvider } from '../i18n/LanguageProvider'
import { TranslationContext, type TranslationContextValue } from '../i18n/translation'
import SettingsLanguagePanel from './SettingsLanguagePanel'

afterEach(cleanup)

function draw(overrides: Partial<TranslationContextValue> = {}) {
  const value: TranslationContextValue = {
    supported: true,
    enabled: false,
    setEnabled: vi.fn(),
    target: 'ru',
    targetOverride: null,
    setTargetOverride: vi.fn(),
    ...overrides
  }
  render(
    <LanguageProvider>
      <TranslationContext.Provider value={value}>
        <SettingsLanguagePanel />
      </TranslationContext.Provider>
    </LanguageProvider>
  )
  return value
}

describe('SettingsLanguagePanel', () => {
  it('в неподдерживаемом браузере прямо говорит причину', () => {
    draw({ supported: false })
    expect(screen.getByText(/Этот браузер не умеет переводить/)).toBeTruthy()
  })

  it('тумблер и выбор языка зовут настройки перевода', () => {
    const value = draw()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(value.setEnabled).toHaveBeenCalledWith(true)

    fireEvent.change(screen.getByLabelText('Переводить на'), { target: { value: 'en' } })
    expect(value.setTargetOverride).toHaveBeenCalledWith('en')
  })
})
