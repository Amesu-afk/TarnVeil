// Право на вход в LiveKit-комнату ЗВОНКА (dmcall:*). Имя такой комнаты вычислимо
// из публичного presence (id участников рассылается всем онлайн), поэтому без проверки
// любой авторизованный мог бы получить токен на чужой звонок и подслушать его.
//
// Стороны пары (dmcall:<idA>_<idB>) допускаются по самому имени комнаты — без состояния.
// Приглашённым в ГРУППОВОЙ звонок (3-й и далее участник, которого нет в имени) выдаём
// временный грант в момент приглашения (см. socket.ts → call_invite).

const grants = new Map<string, number>() // `${room}::${userId}` -> когда истекает (ms)
const GRANT_TTL = 30 * 60 * 1000 // 30 минут — с запасом на дозвон/переподключение

function key(room: string, userId: string): string {
  return `${room}::${userId}`
}

// Выдать право войти в комнату звонка (вызывается при приглашении).
export function grantCallAccess(room: string, userId: string): void {
  grants.set(key(room, userId), Date.now() + GRANT_TTL)
}

// Есть ли действующий грант (с ленивой очисткой просроченных).
export function hasCallAccess(room: string, userId: string): boolean {
  const k = key(room, userId)
  const exp = grants.get(k)
  if (exp === undefined) return false
  if (exp < Date.now()) {
    grants.delete(k)
    return false
  }
  return true
}

// Может ли пользователь получить токен на комнату звонка?
export function canAccessCallRoom(room: string, userId: string): boolean {
  // dmcall:<idA>_<idB> — стороны пары (их id есть в имени комнаты) допущены всегда.
  const ids = room.slice('dmcall:'.length).split('_')
  if (ids.includes(userId)) return true
  // Иначе — только приглашённые в групповой звонок (временный грант).
  return hasCallAccess(room, userId)
}
