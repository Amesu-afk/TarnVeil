import { describe, expect, it } from 'vitest'
import { authorizeMediaRoom } from './mediaAccess'
import { grantCallAccess, revokeCallAccess } from './callGrants'
import type { ActiveUser } from './requireActiveUser'

// Покрыты ветки отказа, срабатывающие ДО обращения к БД: проверка имени комнаты и
// отсутствие гранта на звонок. Успешные пути дополнительно ходят в базу за профилем
// и остаются на интеграционных тестах.

const user: ActiveUser = {
  userId: 'user-1',
  username: 'amesu1',
  isGlobalAdmin: false,
  sessionVersion: 0,
  mustChangePassword: false,
  sessionId: null,
  bannedAt: null,
  bannedUntil: null,
  bannedReason: null,
}

describe('имя медиа-комнаты проверяется до всего остального', () => {
  it('пустое имя отвергается', async () => {
    expect(await authorizeMediaRoom('', user)).toMatchObject({ ok: false, status: 400 })
  })

  it('слишком длинное имя отвергается', async () => {
    expect(await authorizeMediaRoom('a'.repeat(181), user)).toMatchObject({ ok: false, status: 400 })
  })

  // Имя комнаты уезжает в JWT и в control-команды SFU — управляющие символы там
  // недопустимы. Записаны escape-последовательностями: литеральные байты в исходнике
  // невидимы при чтении и теряются при копировании.
  it.each([
    ['перевод строки', 'dmcall:a\nb'],
    ['возврат каретки', 'dmcall:a\rb'],
    ['нулевой байт', 'dmcall:a\u0000b'],
    ['табуляцию', 'dmcall:a\tb'],
    ['DEL', 'dmcall:a\u007fb'],
  ])('отвергает %s в имени комнаты', async (_name, room) => {
    expect(await authorizeMediaRoom(room, user)).toMatchObject({ ok: false, status: 400 })
  })

  it('ровно предельная длина проходит проверку имени и идёт дальше', async () => {
    // 180 символов — граница допустимого: отказ должен быть уже не про имя.
    const result = await authorizeMediaRoom('dmcall:' + 'a'.repeat(173), user)
    expect(result).toMatchObject({ ok: false, status: 403 })
  })

  it('пространственная комната без идентификатора сообщества отвергается', async () => {
    expect(await authorizeMediaRoom('spatial:', user)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('доступ к комнате звонка', () => {
  it('без гранта доступа нет — имя комнаты участия не доказывает', async () => {
    const room = 'dmcall:user-1_user-2'
    expect(await authorizeMediaRoom(room, user)).toMatchObject({ ok: false, status: 403 })
  })

  it('грант, выданный другому участнику, не открывает комнату', async () => {
    const room = 'dmcall:user-1_user-3'
    grantCallAccess(room, 'user-3')
    try {
      expect(await authorizeMediaRoom(room, user)).toMatchObject({ ok: false, status: 403 })
    } finally {
      revokeCallAccess(room, 'user-3')
    }
  })
})
