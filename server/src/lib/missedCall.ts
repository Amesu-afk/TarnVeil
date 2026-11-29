import { prisma } from './prisma'
import { canContact } from './friendship'
import { emitToUser } from './realtime'
import { userWithLastSeenSelect } from './userSelect'

// След непринятого звонка в переписке.
//
// Зачем вообще запись: звонок нигде не хранится — он живёт только в памяти процесса, пока
// идут гудки. Человек с закрытым приложением уведомление мог не увидеть (свернул, был занят,
// уведомления выключены), и тогда он НИКОГДА не узнает, что ему звонили. Отдельный список
// «пропущенных» заводить не стали: положенная в переписку системная строка сама попадает
// в счётчик непрочитанного (routes/read.ts считает входящие) и поднимает диалог в списке,
// то есть индикация появляется во всех трёх местах разом и переживает перезапуск.
//
// content пустой намеренно: текст рисует клиент, и at-rest шифровать тут нечего.

export async function recordMissedCall(callerId: string, calleeId: string): Promise<void> {
  if (callerId === calleeId) return
  try {
    // След «пропущенного» — строка ЛИЧКИ, а в групповом звонке участники не
    // обязаны быть друзьями. Без этой проверки не-друзья получали диалог, который
    // нельзя ни открыть (отправка туда отклоняется canContact), ни продолжить, —
    // ложная отметка в списке у обоих (L8, аудит 2026-11-29). Проверка внутри
    // try: сбой БД здесь не должен ронять сигналинг.
    if (!(await canContact(callerId, calleeId))) return
    const message = await prisma.directMessage.create({
      data: { senderId: callerId, recipientId: calleeId, content: '', kind: 'missed_call' },
      include: {
        sender: { select: userWithLastSeenSelect },
        recipient: { select: userWithLastSeenSelect }
      }
    })
    const out = {
      id: message.id,
      clientId: null,
      replyToId: null,
      replyTo: null,
      content: '',
      kind: message.kind,
      createdAt: message.createdAt,
      editedAt: null,
      deletedAt: null,
      senderId: message.senderId,
      recipientId: message.recipientId,
      pinned: false,
      attachmentUrl: null,
      attachmentName: null,
      attachmentType: null,
      attachmentSize: null,
      sender: message.sender,
      recipient: message.recipient
    }
    // Обеим сторонам: у звонившего в диалоге тоже должно быть видно, что дозвониться не вышло.
    emitToUser(calleeId, 'dm_message', out)
    emitToUser(callerId, 'dm_message', out)
  } catch (error) {
    // Пропущенный звонок — приятное дополнение, а не часть сигналинга: упасть здесь
    // и уронить обработку звонка было бы хуже, чем не оставить записи.
    console.error('recordMissedCall:', error)
  }
}
