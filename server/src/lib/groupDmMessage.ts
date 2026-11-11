import type { Prisma } from '@prisma/client'
import { decryptDM } from './dmCrypto'
import { summarizeReactions } from './reactions'
import { userCardSelect } from './userSelect'


export const groupDmMessageInclude = {
  sender: { select: userCardSelect },
  replyTo: {
    select: {
      id: true,
      content: true,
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

export function groupDmMessageOutput(message: GroupDmMessageWithRelations, viewerId: string) {
  return {
    id: message.id,
    clientId: message.clientId,
    groupId: message.groupId,
    senderId: message.senderId,
    replyToId: message.replyToId,
    replyTo: message.replyTo
      ? {
          ...message.replyTo,
          content: message.replyTo.deletedAt ? '' : decryptDM(message.replyTo.content)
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
    reactions: message.deletedAt ? [] : summarizeReactions(message.reactions, viewerId)
  }
}
