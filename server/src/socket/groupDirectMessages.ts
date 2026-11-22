import { prisma } from '../lib/prisma'
import { blocksWithinGroup } from '../lib/blocks'
import { groupDmMemberIds } from '../lib/groupDmMembers'
import { encryptDM } from '../lib/dmCrypto'
import { sanitizeAttachment, type Attachment } from '../lib/attachment'
import { groupDmMessageInclude, groupDmMessageOutput } from '../lib/groupDmMessage'
import { REACTION_EMOJIS, summarizeReactions } from '../lib/reactions'
import { sendPushToUser } from '../lib/push'
import { userCardSelect } from '../lib/userSelect'
import type { MessageAck, ReactionAck, SocketContext } from './context'

interface GroupDmSendPayload {
  clientId?: string
  replyToId?: string
  groupId?: string
  content?: string
  attachment?: Attachment
}

export function registerGroupDmHandlers({ io, user, displayName, on }: SocketContext) {
  on('group_dm_pin_toggle', async (payload: { messageId?: string }, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
      if (!messageId) return fail('Некорректное сообщение')
      const current = await prisma.groupDmMessage.findUnique({
        where: { id: messageId },
        include: { group: { select: { members: { select: { userId: true } } } } }
      })
      if (!current) return fail('Сообщение не найдено')
      if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
      if (current.deletedAt) return fail('Удалённое сообщение нельзя закрепить')

      // Переключение по прочитанному значению: параллельный тоггл с другого устройства
      // не «залипает», а просто перестаёт быть вторым — ниже отправляем актуальное.
      await prisma.groupDmMessage.updateMany({
        where: { id: messageId, pinned: current.pinned },
        data: { pinned: !current.pinned }
      })
      const message = await prisma.groupDmMessage.findUniqueOrThrow({
        where: { id: messageId },
        include: groupDmMessageInclude
      })
      const hidden = await blocksWithinGroup(current.group.members.map((member) => member.userId))
      for (const member of current.group.members) {
        // Заблокировавший автора не получает и обновлений его сообщения: закрепление
        // подняло бы скрытый текст в шапку группы.
        if (hidden.get(member.userId)?.has(current.senderId)) continue
        io.to(`user:${member.userId}`).emit(
          'group_dm_message_updated',
          groupDmMessageOutput(message, member.userId)
        )
      }
      ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
    } catch (error) {
      console.error('socket "group_dm_pin_toggle":', error)
      fail('Не удалось изменить закрепление')
    }
  })

  // Сообщение в малом групповом диалоге. Содержимое защищаем at-rest;
  // полноценное групповое E2EE потребует отдельного управления ключами группы.
  on('group_dm_send', async (payload: GroupDmSendPayload, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const groupId = typeof payload?.groupId === 'string' ? payload.groupId.trim() : ''
      const content = (payload?.content ?? '').trim()
      const attachment = sanitizeAttachment(payload?.attachment, user.userId)
      const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
      const replyToId = typeof payload?.replyToId === 'string' ? payload.replyToId.trim() : ''
      if (!groupId || (!content && !attachment) || content.length > 2000)
        return fail('Некорректное сообщение')
      if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId))
        return fail('Некорректный идентификатор сообщения')
      if (replyToId && !/^[A-Za-z0-9_-]{8,80}$/.test(replyToId))
        return fail('Некорректная ссылка на сообщение')

      const group = await prisma.groupDm.findUnique({
        where: { id: groupId },
        select: { name: true, members: { select: { userId: true } } }
      })
      if (!group || !group.members.some((member) => member.userId === user.userId))
        return fail('Нет доступа к группе')

      const existing = clientId
        ? await prisma.groupDmMessage.findUnique({
            where: { senderId_clientId: { senderId: user.userId, clientId } },
            include: groupDmMessageInclude
          })
        : null
      if (existing && existing.groupId !== groupId) return fail('Идентификатор сообщения уже использован')

      if (!existing && replyToId) {
        const original = await prisma.groupDmMessage.findUnique({
          where: { id: replyToId },
          select: { groupId: true }
        })
        if (!original || original.groupId !== groupId)
          return fail('Исходное сообщение не найдено в этой группе')
      }

      const message =
        existing ??
        (await prisma.$transaction(async (tx) => {
          const created = await tx.groupDmMessage.create({
            data: {
              clientId: clientId || null,
              replyToId: replyToId || null,
              groupId,
              senderId: user.userId,
              content: encryptDM(content),
              attachmentUrl: attachment?.url ?? null,
              attachmentName: attachment?.name ?? null,
              attachmentType: attachment?.type ?? null,
              attachmentSize: attachment?.size ?? null
            },
            include: groupDmMessageInclude
          })
          await tx.groupDm.update({ where: { id: groupId }, data: { updatedAt: new Date() } })
          return created
        }))
      // Групповая личка — единственное место, где заблокированные остаются в одной
      // комнате: блокировка стирает дружбу и личный диалог, но из общей группы никого
      // не выкидывает. Поэтому фильтруем не право отправить, а доставку: заблокировавший
      // просто не получает сообщение, остальные участники группы получают его как обычно.
      const hidden = await blocksWithinGroup(group.members.map((member) => member.userId))
      for (const member of group.members) {
        if (hidden.get(member.userId)?.has(user.userId)) continue
        io.to(`user:${member.userId}`).emit('group_dm_message', groupDmMessageOutput(message, member.userId))
      }
      // Push шлём только на первой доставке: повтор с тем же clientId (потерянный ack,
      // разрыв сети) переотправляет событие, но уведомлять о нём второй раз не нужно.
      if (!existing) {
        const preview = content || '📎 Вложение'
        for (const member of group.members) {
          if (member.userId === user.userId) continue
          if (hidden.get(member.userId)?.has(user.userId)) continue
          sendPushToUser(
            member.userId,
            {
              title: group.name,
              body: `${displayName}: ${preview}`,
              data: { type: 'group_dm', groupId, messageId: message.id }
            },
            'groupDm'
          ).catch(() => {})
        }
      }
      ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
    } catch (error) {
      console.error('socket "group_dm_send":', error)
      fail('Не удалось отправить сообщение')
    }
  })

  on('group_dm_edit', async (payload: { messageId?: string; content?: string }, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
      const content = (payload?.content ?? '').trim()
      if (!messageId || !content || content.length > 2000) return fail('Некорректный текст сообщения')

      const current = await prisma.groupDmMessage.findUnique({
        where: { id: messageId },
        include: { group: { select: { members: { select: { userId: true } } } } }
      })
      if (!current) return fail('Сообщение не найдено')
      if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
      if (current.senderId !== user.userId) return fail('Можно изменять только свои сообщения')
      if (current.deletedAt) return fail('Удалённое сообщение нельзя изменить')

      const message = await prisma.groupDmMessage.update({
        where: { id: messageId },
        data: { content: encryptDM(content), editedAt: new Date() },
        include: groupDmMessageInclude
      })
      const hidden = await blocksWithinGroup(current.group.members.map((member) => member.userId))
      for (const member of current.group.members) {
        if (hidden.get(member.userId)?.has(current.senderId)) continue
        io.to(`user:${member.userId}`).emit(
          'group_dm_message_updated',
          groupDmMessageOutput(message, member.userId)
        )
      }
      ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
    } catch (error) {
      console.error('socket "group_dm_edit":', error)
      fail('Не удалось изменить сообщение')
    }
  })

  on('group_dm_delete', async (payload: { messageId?: string }, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
      if (!messageId) return fail('Некорректное сообщение')

      const current = await prisma.groupDmMessage.findUnique({
        where: { id: messageId },
        include: { group: { select: { members: { select: { userId: true } } } } }
      })
      if (!current) return fail('Сообщение не найдено')
      if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
      if (current.senderId !== user.userId) return fail('Можно удалять только свои сообщения')

      const message = current.deletedAt
        ? await prisma.groupDmMessage.findUniqueOrThrow({ where: { id: messageId }, include: groupDmMessageInclude })
        : (
            await prisma.$transaction([
              prisma.groupDmMessageReaction.deleteMany({ where: { messageId } }),
              prisma.groupDmMessage.update({
                where: { id: messageId },
                data: {
                  content: '',
                  deletedAt: new Date(),
                  pinned: false,
                  attachmentUrl: null,
                  attachmentName: null,
                  attachmentType: null,
                  attachmentSize: null
                },
                include: groupDmMessageInclude
              })
            ])
          )[1]
      const hidden = await blocksWithinGroup(current.group.members.map((member) => member.userId))
      for (const member of current.group.members) {
        if (hidden.get(member.userId)?.has(current.senderId)) continue
        io.to(`user:${member.userId}`).emit(
          'group_dm_message_updated',
          groupDmMessageOutput(message, member.userId)
        )
      }
      ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
    } catch (error) {
      console.error('socket "group_dm_delete":', error)
      fail('Не удалось удалить сообщение')
    }
  })

  on('group_dm_reaction_toggle', async (payload: { messageId?: string; emoji?: string }, ack?: ReactionAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
      const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : ''
      if (!messageId || !REACTION_EMOJIS.has(emoji)) return fail('Недоступная реакция')

      const message = await prisma.groupDmMessage.findUnique({
        where: { id: messageId },
        select: {
          deletedAt: true,
          senderId: true,
          group: { select: { members: { select: { userId: true } } } }
        }
      })
      if (!message) return fail('Сообщение не найдено')
      if (!message.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
      if (message.deletedAt) return fail('Нельзя реагировать на удалённое сообщение')

      const key = { messageId_userId_emoji: { messageId, userId: user.userId, emoji } }
      const existing = await prisma.groupDmMessageReaction.findUnique({ where: key, select: { id: true } })
      if (existing) {
        // deleteMany вместо delete: параллельный тоггл мог уже снять её.
        await prisma.groupDmMessageReaction.deleteMany({ where: { id: existing.id } })
      } else {
        try {
          await prisma.groupDmMessageReaction.create({ data: { messageId, userId: user.userId, emoji } })
        } catch (error) {
          if ((error as { code?: string }).code !== 'P2002') throw error
        }
      }

      const rows = await prisma.groupDmMessageReaction.findMany({
        where: { messageId },
        select: { emoji: true, userId: true, createdAt: true, user: { select: userCardSelect } },
        orderBy: { createdAt: 'asc' }
      })
      const hidden = await blocksWithinGroup(message.group.members.map((member) => member.userId))
      for (const member of message.group.members) {
        if (hidden.get(member.userId)?.has(message.senderId)) continue
        // Реакции заблокированных вычищаем из сводки: иначе блок оставляет след —
        // счётчик растёт, а от кого, не видно.
        const blocked = hidden.get(member.userId)
        const visible = blocked ? rows.filter((row) => !blocked.has(row.userId)) : rows
        io.to(`user:${member.userId}`).emit('group_dm_reactions_updated', {
          messageId,
          reactions: summarizeReactions(visible, member.userId)
        })
      }
      ack?.({ ok: true, messageId, reactions: summarizeReactions(rows, user.userId) })
    } catch (error) {
      console.error('socket "group_dm_reaction_toggle":', error)
      fail('Не удалось изменить реакцию')
    }
  })

  // «Печатает…» в группе (эфемерно, ничего не храним). Шлём остальным участникам,
  // предварительно убедившись, что отправитель сам состоит в группе.
  on('group_dm_typing', async (payload?: { groupId?: string }) => {
    const groupId = typeof payload?.groupId === 'string' ? payload.groupId.trim() : ''
    if (!groupId) return
    // Индикатор печати приходит чаще любого другого события группы. Членство берём
    // из короткого кеша (обычно без запроса), блокировки — по-прежнему живым запросом,
    // чтобы блокировка начинала действовать сразу, а не через TTL.
    const memberIds = await groupDmMemberIds(groupId)
    if (!memberIds.includes(user.userId)) return
    const hidden = await blocksWithinGroup(memberIds)
    for (const memberId of memberIds) {
      if (memberId === user.userId) continue
      if (hidden.get(memberId)?.has(user.userId)) continue
      io.to(`user:${memberId}`).emit('group_dm_typing', {
        groupId,
        userId: user.userId,
        name: displayName
      })
    }
  })
}
