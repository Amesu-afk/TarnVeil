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

// С кем из `others` у пользователя есть блокировка (в ЛЮБУЮ сторону).
// Один запрос на всю группу — вызывается на каждое групповое сообщение,
// а участников до десяти, и по одному запросу на каждого было бы расточительно.
export async function blockedAmong(userId: string, others: string[]): Promise<Set<string>> {
  const ids = others.filter((id) => id !== userId)
  if (ids.length === 0) return new Set()
  const rows = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: userId, blockedId: { in: ids } },
        { blockedId: userId, blockerId: { in: ids } }
      ]
    },
    select: { blockerId: true, blockedId: true }
  })
  return new Set(rows.map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId)))
}

// Есть ли блокировка внутри набора пользователей — между кем угодно, не только с текущим.
// Нужна на входе в групповую личку: добавить человека в группу, где его кто-то
// заблокировал (или он заблокировал кого-то), значит посадить их в одну комнату,
// в которой оба увидят пустоту вместо собеседника.
export async function anyBlockBetween(a: string[], b: string[]): Promise<boolean> {
  const left = Array.from(new Set(a))
  const right = Array.from(new Set(b))
  if (left.length === 0 || right.length === 0) return false
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: { in: left }, blockedId: { in: right } },
        { blockerId: { in: right }, blockedId: { in: left } }
      ]
    },
    select: { id: true }
  })
  return !!row
}

// Кто кого не видит участникам группы: id участника -> множество тех, с кем у него
// есть блокировка (в любую сторону). Один запрос на всю группу — раздача группового
// сообщения перебирает участников, и запрос на каждого превратил бы отправку в N+1.
// Вторая сторона блока может уже не состоять в группе: бывший автор сообщения или
// реактора всё равно должен оставаться скрытым для заблокировавшего его участника.
export async function blocksWithinGroup(memberIds: string[]): Promise<Map<string, Set<string>>> {
  const ids = Array.from(new Set(memberIds))
  const map = new Map<string, Set<string>>()
  if (ids.length === 0) return map
  const rows = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: { in: ids } },
        { blockedId: { in: ids } }
      ]
    },
    select: { blockerId: true, blockedId: true }
  })
  const add = (a: string, b: string) => {
    const set = map.get(a) ?? new Set<string>()
    set.add(b)
    map.set(a, set)
  }
  for (const row of rows) {
    // Блокировка симметрична по видимости: не видят друг друга ОБА, иначе
    // заблокированный продолжал бы читать того, кто от него закрылся.
    add(row.blockerId, row.blockedId)
    add(row.blockedId, row.blockerId)
  }
  return map
}

// Все, с кем у пользователя есть блокировка (в любую сторону) — и кого он закрыл,
// и кто закрыл его. Список короткий и целиком помещается в `notIn` запроса истории.
export async function blockedIdsFor(userId: string): Promise<string[]> {
  const rows = await prisma.block.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true }
  })
  return Array.from(new Set(rows.map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId))))
}
