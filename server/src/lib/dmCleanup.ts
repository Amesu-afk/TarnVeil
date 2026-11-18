import { prisma } from './prisma'
import { emitToUser } from './realtime'
import type { DmThread } from './dmThread'

// Удаляет переписку (в обе стороны) и шлёт обоим участникам сокет-событие
// `dm_conversation_deleted`, чтобы UI сразу убрал диалог из списка.
// Без thread стираются оба потока — так работают удаление из друзей и блокировка;
// с thread — только названный поток (кнопка «Удалить переписку» внутри чата).
export async function purgeDmConversation(
  userIdA: string,
  userIdB: string,
  thread?: DmThread
): Promise<void> {
  await prisma.directMessage.deleteMany({
    where: {
      ...(thread ? { thread } : {}),
      OR: [
        { senderId: userIdA, recipientId: userIdB },
        { senderId: userIdB, recipientId: userIdA }
      ]
    }
  })
  emitToUser(userIdA, 'dm_conversation_deleted', { userId: userIdB, thread: thread ?? null })
  emitToUser(userIdB, 'dm_conversation_deleted', { userId: userIdA, thread: thread ?? null })
}
