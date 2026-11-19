// Право на вход в TarnMedia-комнату ЗВОНКА (dmcall:*). Имя такой комнаты вычислимо
// из публичного presence (id участников рассылается всем онлайн), поэтому без проверки
// любой авторизованный мог бы получить токен на чужой звонок и подслушать его.
//
// Доступ выдаётся только на время реального звонка. Само имя комнаты не является
// доказательством участия: оно вычислимо из публичных id пользователей.
//
// Грант бывает двух видов:
//  - пользовательский — на время приглашения, пока трубку может взять любое устройство;
//  - сессионный (`user.sid`) — после ответа. Приглашение снимается, и медиа-токен
//    получает только то устройство, которое действительно приняло звонок. Без этого
//    замороженное второе устройство успевало запросить токен и войти в SFU отдельным
//    participantId: собеседник слышал один и тот же голос дважды.

const grants = new Set<string>()

function key(room: string, userId: string, sessionId?: string | null): string {
  return sessionId ? `${room}::${userId}::${sessionId}` : `${room}::${userId}`
}

function sessionPrefix(room: string, userId: string): string {
  return `${room}::${userId}::`
}

// Выдать право войти в комнату звонка (приглашение — без сессии, ответ — с сессией).
export function grantCallAccess(room: string, userId: string, sessionId?: string | null): void {
  grants.add(key(room, userId, sessionId))
}

// Снять право. Без sessionId снимаются и пользовательский грант, и все сессионные:
// вызывающий (removeCallSocket) уже проверил, что у пользователя не осталось сокетов.
export function revokeCallAccess(room: string, userId: string, sessionId?: string | null): void {
  if (sessionId) {
    grants.delete(key(room, userId, sessionId))
    return
  }
  grants.delete(key(room, userId))
  const prefix = sessionPrefix(room, userId)
  for (const grantKey of grants) {
    if (grantKey.startsWith(prefix)) grants.delete(grantKey)
  }
}

export function revokeCallRoom(room: string): void {
  const prefix = `${room}::`
  for (const grantKey of grants) {
    if (grantKey.startsWith(prefix)) grants.delete(grantKey)
  }
}

// Есть ли грант активного звонка. Пользовательский грант действует, пока его не
// сняли при ответе; после ответа совпадение обязано быть по сессии устройства.
export function hasCallAccess(room: string, userId: string, sessionId?: string | null): boolean {
  if (grants.has(key(room, userId))) return true
  return !!sessionId && grants.has(key(room, userId, sessionId))
}

// Может ли пользователь получить токен на комнату звонка?
export function canAccessCallRoom(room: string, userId: string, sessionId?: string | null): boolean {
  return hasCallAccess(room, userId, sessionId)
}
