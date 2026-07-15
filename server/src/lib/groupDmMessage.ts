import type { Prisma } from '@prisma/client'
import { decryptDM } from './dmCrypto'

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const

export const groupDmMessageInclude = {
  sender: { select: userSelect },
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
      sender: { select: userSelect }
    }
  },
  reactions: {
    select: { emoji: true, userId: true },
    orderBy: { createdAt: 'asc' as const }
  }
} as const

export type GroupDmMessageWithRelations = Prisma.GroupDmMessageGetPayload<{
  include: typeof groupDmMessageInclude
}>

export function summarizeGroupDmReactions(rows: { emoji: string; userId: string }[], viewerId: string) {
  const grouped = new Map<string, { emoji: string; count: number; mine: boolean }>()
  for (const row of rows) {
    const current = grouped.get(row.emoji)
    if (current) {
      current.count += 1
      if (row.userId === viewerId) current.mine = true
    } else {
      grouped.set(row.emoji, { emoji: row.emoji, count: 1, mine: row.userId === viewerId })
    }
  }
  return Array.from(grouped.values())
}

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
    reactions: message.deletedAt ? [] : summarizeGroupDmReactions(message.reactions, viewerId)
  }
}
