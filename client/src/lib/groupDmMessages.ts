import type { DMReactionSummary, GroupDmMessage } from '../app/AppData'

// Переходы состояния списка сообщений ГРУППОВОГО диалога. Намеренно отдельный модуль
// от lib/dmMessages, а не общий с личкой:
//  - у GroupDmMessage нет статуса 'read' (в группах нет отметок о прочтении), поэтому
//    здесь всегда 'sent', тогда как личка бережёт уже проставленные две галочки;
//  - превью ответа в группах различает голосовые сообщения, а личка — нет.
// Объединение этих двух наборов молча изменило бы интерфейс групп.

export function mergeGroupMessage(list: GroupDmMessage[], delivered: GroupDmMessage) {
  const found = list.some(
    (message) => message.id === delivered.id || (!!delivered.clientId && message.clientId === delivered.clientId)
  )
  if (!found) return [...list, { ...delivered, delivery: 'sent' as const }]
  return list.map((message) =>
    message.id === delivered.id || (!!delivered.clientId && message.clientId === delivered.clientId)
      ? { ...delivered, delivery: 'sent' as const }
      : message
  )
}

export function applyGroupMessageUpdate(list: GroupDmMessage[], updated: GroupDmMessage) {
  return list.map((message) => {
    if (message.id === updated.id) return { ...updated, delivery: 'sent' as const }
    if (message.replyTo?.id !== updated.id) return message
    return {
      ...message,
      replyTo: {
        ...message.replyTo,
        content: updated.content,
        attachmentUrl: updated.attachmentUrl,
        attachmentName: updated.attachmentName,
        attachmentType: updated.attachmentType,
        editedAt: updated.editedAt,
        deletedAt: updated.deletedAt,
      },
    }
  })
}

export function applyGroupReactionUpdate(
  list: GroupDmMessage[],
  messageId: string,
  reactions: DMReactionSummary[]
) {
  return list.map((message) => (message.id === messageId ? { ...message, reactions } : message))
}

export function replyPreviewText(message: NonNullable<GroupDmMessage['replyTo']> | GroupDmMessage) {
  if (message.deletedAt) return 'Сообщение удалено'
  if (message.content) return message.content
  if ((message.attachmentType || '').startsWith('audio')) return 'Голосовое сообщение'
  return message.attachmentName || 'Вложение'
}
