// Продление сессии без перезапуска приложения.
//
// Сервер продлевает токен скольжением: раз в сутки /auth/me и /auth/media-token
// возвращают renewedToken (server/src/lib/auth.ts). Раньше токен жил 7 дней без
// продления — каждого выкидывало на вход раз в неделю, а гость, у которого пароля нет,
// терял аккаунт насовсем.
//
// Почему новый токен не кладётся в состояние React. Токен в App.tsx — зависимость всей
// оболочки: его смена пересоздаёт сокет (AppData) и перезагружает все списки, а разрыв
// сокета завершает идущий звонок. Поэтому продление живёт здесь, вне React: старый
// токен остаётся «именем» сессии, а в заголовок каждого запроса и в рукопожатие сокета
// подставляется последний выданный токен той же цепочки.

let chain = new Set<string>() // прежние токены сессии, которые заменены продлением
let latest: string | null = null
const listeners = new Set<(token: string) => void>()

// Последний токен той же сессии — именно его и надо отправлять вместо переданного.
export function currentToken(token: string): string {
  return latest && chain.has(token) ? latest : token
}

// Принять продлённый токен, выданный в ответ на запрос с токеном `sentWith`.
export function adoptRenewedToken(sentWith: string, renewed: unknown): void {
  if (typeof renewed !== 'string' || !renewed || renewed === latest) return
  const sent = currentToken(sentWith)
  // Пока шёл запрос, могли выйти или войти в другой аккаунт — продление прежнего
  // токена новому входу чужое, а вышедшему не нужно вовсе.
  let stored: string | null = sent
  try {
    stored = localStorage.getItem('token')
  } catch {
    /* хранилище недоступно (приватный режим) — живём только в памяти */
  }
  if (stored !== sent) return
  // Цепочка продолжается, если запрос ушёл с её токеном; иначе это новая сессия.
  if (!chain.has(sentWith) && sentWith !== latest) chain = new Set()
  chain.add(sentWith)
  chain.add(sent)
  latest = renewed
  try {
    localStorage.setItem('token', renewed)
  } catch {
    /* см. выше */
  }
  listeners.forEach((listener) => listener(renewed))
}

// Подписка на продление — тем, кто хранит токен у себя (сессия уведомлений Android).
export function onTokenRenewed(listener: (token: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Только для тестов.
export function resetSessionTokenForTests(): void {
  chain = new Set()
  latest = null
  listeners.clear()
}
