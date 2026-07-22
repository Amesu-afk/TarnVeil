import { describe, expect, it } from 'vitest'
import { grantMediaPresence, hasMediaPresence, revokeMediaPresence } from './mediaPresence'

// Присутствие в голосовой комнате — обязательное условие выдачи медиа-токена
// (см. /media/session: без него токен не выдаётся никому, кроме звонков dmcall).
// Состояние глобальное, поэтому каждый тест берёт своё имя комнаты.

let counter = 0
const freshRoom = () => `room-${counter++}`

describe('присутствие в медиа-комнате', () => {
  it('по умолчанию присутствия нет', () => {
    expect(hasMediaPresence(freshRoom(), 'user-1')).toBe(false)
  })

  it('появляется после входа и исчезает после выхода', () => {
    const room = freshRoom()
    grantMediaPresence(room, 'user-1', 'socket-1')
    expect(hasMediaPresence(room, 'user-1')).toBe(true)

    revokeMediaPresence(room, 'user-1', 'socket-1')
    expect(hasMediaPresence(room, 'user-1')).toBe(false)
  })

  // Две вкладки или телефон рядом с десктопом: закрытие одной сессии не должно
  // выкидывать пользователя из комнаты, пока жива вторая.
  it('переживает закрытие одного из нескольких подключений', () => {
    const room = freshRoom()
    grantMediaPresence(room, 'user-1', 'socket-1')
    grantMediaPresence(room, 'user-1', 'socket-2')

    revokeMediaPresence(room, 'user-1', 'socket-1')
    expect(hasMediaPresence(room, 'user-1')).toBe(true)

    revokeMediaPresence(room, 'user-1', 'socket-2')
    expect(hasMediaPresence(room, 'user-1')).toBe(false)
  })

  it('повторный вход тем же сокетом не создаёт второго присутствия', () => {
    const room = freshRoom()
    grantMediaPresence(room, 'user-1', 'socket-1')
    grantMediaPresence(room, 'user-1', 'socket-1')

    revokeMediaPresence(room, 'user-1', 'socket-1')
    expect(hasMediaPresence(room, 'user-1')).toBe(false)
  })

  it('не путает пользователей внутри одной комнаты', () => {
    const room = freshRoom()
    grantMediaPresence(room, 'user-1', 'socket-1')
    expect(hasMediaPresence(room, 'user-2')).toBe(false)

    revokeMediaPresence(room, 'user-2', 'socket-9')
    expect(hasMediaPresence(room, 'user-1')).toBe(true)
  })

  it('не путает комнаты одного пользователя', () => {
    const first = freshRoom()
    const second = freshRoom()
    grantMediaPresence(first, 'user-1', 'socket-1')

    expect(hasMediaPresence(second, 'user-1')).toBe(false)
    revokeMediaPresence(second, 'user-1', 'socket-1')
    expect(hasMediaPresence(first, 'user-1')).toBe(true)
  })

  it('выход без входа безвреден', () => {
    const room = freshRoom()
    expect(() => revokeMediaPresence(room, 'user-1', 'socket-1')).not.toThrow()
    expect(hasMediaPresence(room, 'user-1')).toBe(false)
  })

  it('комнатой можно пользоваться повторно после того, как все вышли', () => {
    const room = freshRoom()
    grantMediaPresence(room, 'user-1', 'socket-1')
    revokeMediaPresence(room, 'user-1', 'socket-1')

    grantMediaPresence(room, 'user-1', 'socket-2')
    expect(hasMediaPresence(room, 'user-1')).toBe(true)
    revokeMediaPresence(room, 'user-1', 'socket-2')
  })
})
