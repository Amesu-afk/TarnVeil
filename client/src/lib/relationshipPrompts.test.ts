// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  blockUserPrompt,
  clearConversationPrompt,
  confirmBlockUser,
  confirmClearConversation,
  confirmRemoveFriend,
  removeFriendPrompt,
} from './relationshipPrompts'
import { translateRussian } from '../i18n/LanguageProvider'

// Все три действия стирают переписку у ОБОИХ участников и отката не имеют.
// Поэтому проверяем не формулировку ради формулировки, а два обязательных свойства:
// предупреждение про безвозвратность и про второго человека — и что отказ означает отказ.

const prompts = [
  ['разрыв дружбы', removeFriendPrompt('Анна')],
  ['очистка переписки', clearConversationPrompt('Анна')],
  ['блокировка', blockUserPrompt('Анна')],
] as const

describe('подтверждения необратимых действий', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each(prompts)('%s предупреждает о безвозвратной потере у обоих', (_case, text) => {
    expect(text).toContain('Анна')
    expect(text).toContain('безвозвратно')
    expect(text).toContain('и у вас, и у собеседника')
  })

  // Предупреждение обязано доходить и до англоязычного читателя. Каталог переводов
  // собирается по литералам из исходников, поэтому строка, склеенная во время работы,
  // молча осталась бы русской — здесь это и проверяется, на живом переводчике.
  it.each(prompts)('%s переводится на английский целиком', (_case, text) => {
    const english = translateRussian(text)
    expect(english).toContain('Анна')
    expect(english).toContain('for good')
    expect(english).toContain('for you and for them')
  })

  it('блокировка не забывает и о своих последствиях, кроме удаления истории', () => {
    const text = blockUserPrompt('Анна')
    expect(text).toContain('звонки')
    expect(text).toContain('дружба')
  })

  it.each([
    ['confirmRemoveFriend', confirmRemoveFriend],
    ['confirmClearConversation', confirmClearConversation],
    ['confirmBlockUser', confirmBlockUser],
  ] as const)('%s спрашивает пользователя и возвращает его ответ', async (_name, confirmAction) => {
    // Без DialogProvider обёртка честно падает на нативный confirm — тест подменяет его.
    const confirmSpy = vi.fn((_message?: string) => false)
    vi.stubGlobal('confirm', confirmSpy)

    expect(await confirmAction('Анна')).toBe(false)
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(String(confirmSpy.mock.calls[0][0])).toContain('безвозвратно')

    confirmSpy.mockReturnValue(true)
    expect(await confirmAction('Анна')).toBe(true)
  })
})
