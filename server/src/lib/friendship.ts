import { prisma } from './prisma'
import { isBlocked } from './blocks'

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

// Можно ли этим двоим общаться: дружат И между ними нет блокировки.
//
// Блокировка стирает дружбу (routes/blocks.ts), поэтому одной проверки дружбы
// «обычно» хватает — но именно «обычно»: дружба и блок живут в разных таблицах
// без общего ограничения, и любая будущая дорожка, создающая дружбу (принятие
// старой заявки, восстановление, импорт), молча вернёт заблокированному
// и личку, и звонок. Проверка блока стоит один индексированный запрос,
// а её отсутствие стоит доверия к слову «заблокировать».
export async function canContact(a: string, b: string): Promise<boolean> {
  if (!(await areFriends(a, b))) return false
  return !(await isBlocked(a, b))
}
