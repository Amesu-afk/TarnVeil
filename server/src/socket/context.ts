import type { Server, Socket } from 'socket.io'
import type { TokenPayload } from '../lib/auth'
import type { ReactionSummary } from '../lib/reactions'

// Роль глобального администратора всегда берётся из БД в socket middleware, а не
// из JWT. Это не позволяет старому или поддельному claim влиять на доступ.
export interface SocketUser extends TokenPayload {
  isGlobalAdmin: boolean
}

// Регистрация обработчика события. Не socket.on напрямую: index.ts подмешивает сюда
// антифлуд и защиту процесса от исключений в обработчике — доменным модулям об этом
// знать не нужно, они просто получают готовую функцию в контексте.
export type RegisterEvent = <Args extends unknown[]>(
  event: string,
  handler: (...args: Args) => unknown
) => void

// Всё, что доменный модуль знает о подключении. Собирается один раз на соединение
// в index.ts и раздаётся в register*Handlers каждого домена.
export interface SocketContext {
  io: Server
  socket: Socket
  user: SocketUser
  displayName: string
  on: RegisterEvent
}

// Ack-коллбэк отправки/правки сообщения. Один тип на личку и группы: клиент
// обрабатывает результат одинаково, разводить их в два имени нечего.
export type MessageAck = (
  result: { ok: true; message: Record<string, unknown> } | { ok: false; error: string }
) => void

export type ReactionAck = (
  result:
    | { ok: true; messageId: string; reactions: ReactionSummary[] }
    | { ok: false; error: string }
) => void
