import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'

// «Могильный» пользователь: на него перепривязывается общий контент удалённых
// аккаунтов, чтобы темы форума, посты и события не исчезали вместе с автором.
// Логин навсегда занят unique-индексом, а хэш пароля заведомо невалиден:
// войти под этим аккаунтом нельзя.
export const DELETED_USER_ID = 'deleted-user'
export const DELETED_USERNAME = 'deleted-user'

type Tx = Prisma.TransactionClient

async function ensureTombstoneUser(tx: Tx): Promise<void> {
  await tx.user.upsert({
    where: { id: DELETED_USER_ID },
    update: {},
    create: {
      id: DELETED_USER_ID,
      username: DELETED_USERNAME,
      usernameLower: DELETED_USERNAME,
      displayName: 'Удалённый пользователь',
      // Ни bcrypt, ни scrypt: verifyPassword на таком хэше всегда false.
      passwordHash: '!deleted-account-cannot-login!'
    }
  })
}

// Общая транзакция для /auth/delete и админского удаления: сначала отдать другим
// людям то, что принадлежит им, и только потом удалить аккаунт. Порядок важен:
// внешние ключи после миграции 20261207190000 стоят на Restrict.
export async function deleteAccountPreservingSharedContent(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ensureTombstoneUser(tx)

    // Групповой чат переходит самому раннему оставшемуся участнику; группу,
    // из которой все уже вышли, удаляем вместе с владельцем.
    const ownedGroups = await tx.groupDm.findMany({
      where: { ownerId: userId },
      select: {
        id: true,
        members: {
          where: { userId: { not: userId } },
          orderBy: { joinedAt: 'asc' },
          take: 1,
          select: { userId: true }
        }
      }
    })
    for (const group of ownedGroups) {
      const heir = group.members[0]
      if (heir) {
        await tx.groupDm.update({ where: { id: group.id }, data: { ownerId: heir.userId } })
      } else {
        await tx.groupDm.delete({ where: { id: group.id } })
      }
    }

    // Темы, посты и события остаются, но уже от имени tombstone-пользователя:
    // ответы и участие других людей не теряются.
    await tx.discussion.updateMany({ where: { authorId: userId }, data: { authorId: DELETED_USER_ID } })
    await tx.post.updateMany({ where: { authorId: userId }, data: { authorId: DELETED_USER_ID } })
    await tx.event.updateMany({ where: { organizerId: userId }, data: { organizerId: DELETED_USER_ID } })

    // Серверы пользователя и его сообщения в чужих серверах удаляются целиком,
    // как и раньше; остальные собственные данные уходят каскадом.
    await tx.server.deleteMany({ where: { ownerId: userId } })
    await tx.message.deleteMany({ where: { authorId: userId } })
    await tx.user.delete({ where: { id: userId } })
  })
}
