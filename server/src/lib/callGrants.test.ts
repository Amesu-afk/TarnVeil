import { describe, expect, it } from 'vitest'
import { canAccessCallRoom, grantCallAccess, hasCallAccess, revokeCallAccess, revokeCallRoom } from './callGrants'

// Гранты — единственное, что отделяет авторизованного пользователя от токена на чужой
// звонок: имя dmcall-комнаты вычислимо из публичного presence и доказательством участия
// не является. Состояние модуля глобальное, поэтому каждый тест берёт своё имя комнаты.

let roomCounter = 0
const freshRoom = () => `dmcall:test${roomCounter++}_room`

describe('гранты на комнату звонка', () => {
  it('без гранта доступа нет', () => {
    expect(canAccessCallRoom(freshRoom(), 'user-1')).toBe(false)
  })

  it('выданный грант открывает доступ', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1')
    expect(canAccessCallRoom(room, 'user-1')).toBe(true)
  })

  // Грант именной: приглашение одного участника не должно пускать в комнату всех.
  it('не распространяется на других пользователей', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1')
    expect(canAccessCallRoom(room, 'user-2')).toBe(false)
  })

  it('не распространяется на другие комнаты того же пользователя', () => {
    const room = freshRoom()
    const other = freshRoom()
    grantCallAccess(room, 'user-1')
    expect(canAccessCallRoom(other, 'user-1')).toBe(false)
  })

  it('отзыв закрывает доступ только отозванному', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1')
    grantCallAccess(room, 'user-2')
    revokeCallAccess(room, 'user-1')

    expect(canAccessCallRoom(room, 'user-1')).toBe(false)
    expect(canAccessCallRoom(room, 'user-2')).toBe(true)
  })

  it('повторная выдача после отзыва снова открывает доступ', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1')
    revokeCallAccess(room, 'user-1')
    grantCallAccess(room, 'user-1')
    expect(canAccessCallRoom(room, 'user-1')).toBe(true)
  })

  it('отзыв несуществующего гранта безвреден', () => {
    const room = freshRoom()
    expect(() => revokeCallAccess(room, 'never-granted')).not.toThrow()
    expect(canAccessCallRoom(room, 'never-granted')).toBe(false)
  })
})

describe('завершение звонка снимает гранты комнаты', () => {
  it('убирает всех участников разом', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1')
    grantCallAccess(room, 'user-2')
    revokeCallRoom(room)

    expect(canAccessCallRoom(room, 'user-1')).toBe(false)
    expect(canAccessCallRoom(room, 'user-2')).toBe(false)
  })

  it('не задевает другие комнаты', () => {
    const room = freshRoom()
    const survivor = freshRoom()
    grantCallAccess(room, 'user-1')
    grantCallAccess(survivor, 'user-1')
    revokeCallRoom(room)

    expect(canAccessCallRoom(survivor, 'user-1')).toBe(true)
  })

  // Ключ гранта — `${room}::${userId}`, а отзыв комнаты идёт по префиксу. Разделитель
  // из двух двоеточий и защищает комнату, чьё имя начинается с имени отзываемой.
  it('не снимает гранты у комнаты с похожим именем', () => {
    const room = 'dmcall:aaa_bbb'
    const similar = 'dmcall:aaa_bbbccc'
    grantCallAccess(room, 'user-1')
    grantCallAccess(similar, 'user-1')
    revokeCallRoom(room)

    expect(canAccessCallRoom(room, 'user-1')).toBe(false)
    expect(canAccessCallRoom(similar, 'user-1')).toBe(true)
    revokeCallRoom(similar)
  })
})

describe('hasCallAccess и canAccessCallRoom', () => {
  it('отвечают одинаково — это одна и та же проверка', () => {
    const room = freshRoom()
    expect(hasCallAccess(room, 'user-1')).toBe(canAccessCallRoom(room, 'user-1'))
    grantCallAccess(room, 'user-1')
    expect(hasCallAccess(room, 'user-1')).toBe(canAccessCallRoom(room, 'user-1'))
  })

  it('после ответа пускает только сессию принявшего устройства', () => {
    const room = freshRoom()
    // Приглашение: пока трубку не взяли, доступ есть у пользователя целиком.
    grantCallAccess(room, 'user-1')
    expect(canAccessCallRoom(room, 'user-1', 'phone')).toBe(true)
    // Ответ: пользовательский грант снят, выдан сессионный.
    revokeCallAccess(room, 'user-1')
    grantCallAccess(room, 'user-1', 'phone')
    expect(canAccessCallRoom(room, 'user-1', 'phone')).toBe(true)
    expect(canAccessCallRoom(room, 'user-1', 'frozen-tablet')).toBe(false)
    expect(canAccessCallRoom(room, 'user-1')).toBe(false)
  })

  it('снятие доступа без сессии очищает и сессионные гранты', () => {
    const room = freshRoom()
    grantCallAccess(room, 'user-1', 'phone')
    grantCallAccess(room, 'user-1', 'tablet')
    revokeCallAccess(room, 'user-1')
    expect(canAccessCallRoom(room, 'user-1', 'phone')).toBe(false)
    expect(canAccessCallRoom(room, 'user-1', 'tablet')).toBe(false)
  })
})
