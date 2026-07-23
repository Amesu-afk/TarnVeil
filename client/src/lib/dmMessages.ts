import type { DMMessage, DMReactionSummary } from '../app/AppData'

// Переходы состояния списка сообщений личного диалога. Вынесены из DmPage, чтобы
// покрыть тестами: здесь живут задвоение сообщений, откат галочки «прочитано» и
// рассинхрон превью ответа — то, что видно пользователю сразу.
//
// Групповые диалоги намеренно НЕ переиспользуют этот модуль: у GroupDmMessage нет
// статуса 'read' (в группах нет отметок о прочтении), а превью ответа там своё —
// с отдельной подписью для голосовых. См. GroupDmPage.

// Идентификатор оптимистичного сообщения: по нему сервер распознаёт повтор отправки,
// а клиент схлопывает свою копию с пришедшей от сервера (см. mergeDelivered).
export function newDmClientId(): string {
  return `dm:${crypto.randomUUID()}`
}

export function mergeDelivered(list: DMMessage[], delivered: DMMessage): DMMessage[] {
  let replaced = false
  const next: DMMessage[] = []
  for (const item of list) {
    const sameMessage = item.id === delivered.id || (!!delivered.clientId && item.clientId === delivered.clientId)
    if (sameMessage) {
      // не «откатываем» уже прочитанное (две галочки) до простой доставки, если эхо пришло позже
      if (!replaced) next.push({ ...delivered, delivery: item.delivery === 'read' ? 'read' : 'sent' })
      replaced = true
    } else {
      next.push(item)
    }
  }
  if (!replaced) next.push({ ...delivered, delivery: 'sent' })
  return next
}

// При загрузке истории проставляем статус своим сообщениям: «прочитано» (две галочки) тем,
// что отправлены не позже отметки прочтения собеседника (peerReadAt), остальным — «доставлено».
export function withDeliveryFromRead(list: DMMessage[], meId: string, peerReadAt: string | null): DMMessage[] {
  const readMs = peerReadAt ? new Date(peerReadAt).getTime() : 0
  return list.map((m) => ({
    ...m,
    delivery: (m.senderId === meId && readMs && new Date(m.createdAt).getTime() <= readMs
      ? 'read'
      : 'sent') as DMMessage['delivery'],
  }))
}

export type ReplySource = DMMessage | NonNullable<DMMessage['replyTo']>

export function replyPreviewText(message: ReplySource): string {
  if (message.deletedAt) return 'Сообщение удалено'
  return message.content || (message.attachmentName ? `📎 ${message.attachmentName}` : 'Вложение')
}

export function applyMessageUpdate(list: DMMessage[], updated: DMMessage): DMMessage[] {
  return list.map((message) => {
    if (message.id === updated.id)
      return {
        ...updated,
        reactions: updated.reactions ?? message.reactions,
        delivery: message.delivery === 'read' ? 'read' : 'sent',
      }
    if (message.replyTo?.id === updated.id) {
      return {
        ...message,
        replyTo: {
          id: updated.id,
          content: updated.content,
          senderId: updated.senderId,
          attachmentUrl: updated.attachmentUrl,
          attachmentName: updated.attachmentName,
          attachmentType: updated.attachmentType,
          editedAt: updated.editedAt,
          deletedAt: updated.deletedAt,
          sender: updated.sender,
        },
      }
    }
    return message
  })
}

export function applyReactionUpdate(
  list: DMMessage[],
  messageId: string,
  reactions: DMReactionSummary[]
): DMMessage[] {
  return list.map((message) => (message.id === messageId ? { ...message, reactions } : message))
}
