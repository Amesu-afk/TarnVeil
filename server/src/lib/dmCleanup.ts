import { prisma } from './prisma'
import { emitToUser } from './realtime'

// Удаляет ВСЮ переписку (в обе стороны) и шлёт обоим участникам сокет-событие
// `dm_conversation_deleted`, чтобы UI сразу убрал диалог из списка.
// Используется и при удалении из друзей, и при блокировке, и при явной кнопке
// «Удалить переписку».
export async function purgeDmConversation(userIdA: string, userIdB: string): Promise<void> {
  await prisma.directMessage.deleteMany({
    where: {
      OR: [
        { senderId: userIdA, recipientId: userIdB },
        { senderId: userIdB, recipientId: userIdA }
      ]
    }
  })
  emitToUser(userIdA, 'dm_conversation_deleted', { userId: userIdB })
  emitToUser(userIdB, 'dm_conversation_deleted', { userId: userIdA })
}
