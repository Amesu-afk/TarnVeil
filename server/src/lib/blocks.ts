import { prisma } from './prisma'

// Заблокирован ли контакт между двумя пользователями (в ЛЮБУЮ сторону).
// Если a заблокировал b ИЛИ b заблокировал a — общаться/звонить/добавляться нельзя.
export async function isBlocked(a: string, b: string): Promise<boolean> {
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a }
      ]
    },
    select: { id: true }
  })
  return !!row
}
