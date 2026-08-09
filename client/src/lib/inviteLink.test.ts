import { describe, expect, it } from 'vitest'
import { findInviteInText } from './inviteLink'

// Разбор ссылки-приглашения в тексте сообщения. Ошибиться тут дорого в обе стороны:
// не узнать свою ссылку — оставить человеку голый /#/join/КОД вместо карточки;
// узнать чужую — предложить «Присоединиться» к чему попало.

describe('приглашение в тексте сообщения', () => {
  it('узнаёт то, что отправляет сама модалка приглашения', () => {
    const found = findInviteInText('Приглашаю тебя в сообщество «Клуб» — заходи: https://tarnveil.ru/#/join/aB3xY7_z')
    expect(found?.code).toBe('aB3xY7_z')
    // Ссылку убираем, слова оставляем — и без оборванного хвоста «— заходи:»
    expect(found?.text).toBe('Приглашаю тебя в сообщество «Клуб»')
  })

  it('работает на локальной разработке и в десктопной сборке', () => {
    expect(findInviteInText('http://localhost:5173/#/join/CODE1234')?.code).toBe('CODE1234')
    expect(findInviteInText('загляни #/join/CODE1234')?.code).toBe('CODE1234')
  })

  it('понимает и короткую форму /invite/', () => {
    expect(findInviteInText('https://tarnveil.ru/invite/abcd1234')?.code).toBe('abcd1234')
  })

  it('обычное сообщение приглашением не считает', () => {
    expect(findInviteInText('Привет! Как дела?')).toBeNull()
    expect(findInviteInText('вот ссылка https://example.com/article/12345')).toBeNull()
  })

  it('текст без слов оставляет пустым — тогда в переписке будет только карточка', () => {
    expect(findInviteInText('https://tarnveil.ru/#/join/aB3xY7_z')?.text).toBe('')
  })

  it('несколько приглашений: карточка по первому, голых ссылок не остаётся', () => {
    const found = findInviteInText('вот тут /#/join/first123 и ещё /#/join/second12')
    expect(found?.code).toBe('first123')
    expect(found?.text).not.toContain('join/')
  })

  it('слово join в обычной ссылке кодом не считается', () => {
    // Нет кода после join/ — значит это не приглашение
    expect(findInviteInText('https://example.com/join/')).toBeNull()
  })

  it('повторный разбор даёт тот же результат', () => {
    // Регулярка с флагом g хранит позицию поиска: без сброса второй вызов промахнулся бы
    const text = 'Заходи: https://tarnveil.ru/#/join/aB3xY7_z'
    expect(findInviteInText(text)?.code).toBe(findInviteInText(text)?.code)
  })
})
