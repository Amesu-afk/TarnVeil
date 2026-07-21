// Право на вход в TarnMedia-комнату ЗВОНКА (dmcall:*). Имя такой комнаты вычислимо
// из публичного presence (id участников рассылается всем онлайн), поэтому без проверки
// любой авторизованный мог бы получить токен на чужой звонок и подслушать его.
//
// Доступ выдаётся только на время реального звонка. Само имя комнаты не является
// доказательством участия: оно вычислимо из публичных id пользователей.

const grants = new Set<string>() // `${room}::${userId}` — только пока CallState активен

function key(room: string, userId: string): string {
  return `${room}::${userId}`
}

// Выдать право войти в комнату звонка (вызывается при приглашении).
export function grantCallAccess(room: string, userId: string): void {
  grants.add(key(room, userId))
}

export function revokeCallAccess(room: string, userId: string): void {
  grants.delete(key(room, userId))
}

export function revokeCallRoom(room: string): void {
  const prefix = `${room}::`
  for (const grantKey of grants) {
    if (grantKey.startsWith(prefix)) grants.delete(grantKey)
  }
}

// Есть ли грант активного звонка.
export function hasCallAccess(room: string, userId: string): boolean {
  return grants.has(key(room, userId))
}

// Может ли пользователь получить токен на комнату звонка?
export function canAccessCallRoom(room: string, userId: string): boolean {
  return hasCallAccess(room, userId)
}
