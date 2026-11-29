import type { Prisma } from '@prisma/client'
import { decryptDM } from './dmCrypto'
import { summarizeReactions } from './reactions'
import { userCardSelect } from './userSelect'


export const groupDmMessageInclude = {
  sender: { select: userCardSelect },
  replyTo: {
    select: {
      id: true,
      groupId: true,
      content: true,
      createdAt: true,
      senderId: true,
      attachmentUrl: true,
      attachmentName: true,
      attachmentType: true,
      editedAt: true,
      deletedAt: true,
      sender: { select: userCardSelect }
    }
  },
  reactions: {
    select: { emoji: true, userId: true, createdAt: true, user: { select: userCardSelect } },
    orderBy: { createdAt: 'asc' as const }
  }
} as const

export type GroupDmMessageWithRelations = Prisma.GroupDmMessageGetPayload<{
  include: typeof groupDmMessageInclude
}>

export interface GroupDmMessageVisibilityFields {
  groupId: string
  senderId: string
  createdAt: Date
  deletedAt: Date | null
}

export interface GroupDmMessageViewer {
  userId: string
  membership: { groupId: string; joinedAt: Date } | null
  blockedIds: ReadonlySet<string>
}

// Единый ACL строки сообщения малого группового диалога. Участник видит метаданные
// и tombstone только своей группы, созданные после входа и не присланные заблокированным.
export function isGroupDmMessageVisible(
  message: GroupDmMessageVisibilityFields,
  viewer: GroupDmMessageViewer
): boolean {
  return !!viewer.membership &&
    viewer.membership.groupId === message.groupId &&
    message.createdAt.getTime() >= viewer.membership.joinedAt.getTime() &&
    !viewer.blockedIds.has(message.senderId)
}

// Содержимое доступно только у неудалённой видимой строки. Операции pin/reply/edit/
// reaction и quote используют именно этот предикат.
export function isGroupDmMessageReadable(
  message: GroupDmMessageVisibilityFields,
  viewer: GroupDmMessageViewer
): boolean {
  return message.deletedAt === null && isGroupDmMessageVisible(message, viewer)
}

export function groupDmMessageOutput(message: GroupDmMessageWithRelations, viewer: GroupDmMessageViewer) {
  // Цитата — такое же сообщение со своим ACL. Если исходник скрыт (блок,
  // более позднее вступление или удаление), не раскрываем даже его id превью.
  const replyVisible = !!message.replyTo && isGroupDmMessageReadable(message.replyTo, viewer)
  const reactions = message.deletedAt
    ? []
    : message.reactions.filter((reaction) => !viewer.blockedIds.has(reaction.userId))

  return {
    id: message.id,
    clientId: message.clientId,
    groupId: message.groupId,
    senderId: message.senderId,
    replyToId: replyVisible ? message.replyToId : null,
    replyTo: replyVisible && message.replyTo
      ? {
          ...message.replyTo,
          content: decryptDM(message.replyTo.content)
        }
      : null,
    content: message.deletedAt ? '' : decryptDM(message.content),
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    deletedAt: message.deletedAt,
    pinned: message.pinned,
    attachmentUrl: message.attachmentUrl,
    attachmentName: message.attachmentName,
    attachmentType: message.attachmentType,
    attachmentSize: message.attachmentSize,
    sender: message.sender,
    reactions: summarizeReactions(reactions, viewer.userId)
  }
}
