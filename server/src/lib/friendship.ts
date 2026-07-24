import { prisma } from './prisma'

// Дружат ли двое (принятая заявка в любую сторону). Проверка прав для сокет-событий
// (личка, «печатает», звонки) — общаться/звонить можно только друзьям.
export async function areFriends(a: string, b: string): Promise<boolean> {
  const fr = await prisma.friendship.findFirst({
    where: {
      status: 'accepted',
      OR: [
        { requesterId: a, addresseeId: b },
        { requesterId: b, addresseeId: a }
      ]
    },
    select: { id: true }
  })
  return !!fr
}
