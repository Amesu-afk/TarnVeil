import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { blockedIdsFor } from './blocks'
import { userCardSelect } from './userSelect'
import { summarizeReactions } from './reactions'
import { embedForClient } from './embed'

type Cursor = { time: string; id: string }
type PageQuery = { limit?: string; after?: string; before?: string; start?: string; latest?: string }
export class InvalidDiscussionPageQuery extends Error {}
const invalid = () => { throw new InvalidDiscussionPageQuery('Некорректная страница обсуждения') }
function decode(value: string | undefined): Cursor | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > 256 || !/^[\w-]+$/.test(value)) return invalid()
  try {
    const c = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor
    if (typeof c.id !== 'string' || !/^[\w-]{1,100}$/.test(c.id) || typeof c.time !== 'string' || new Date(c.time).toISOString() !== c.time) return invalid()
    return c
  } catch { return invalid() }
}
const encode = (post: { id: string; createdAt: Date }) => Buffer.from(JSON.stringify({ time: post.createdAt.toISOString(), id: post.id })).toString('base64url')
function boundary(c: Cursor, direction: 'before' | 'after' | 'start'): Prisma.PostWhereInput {
  const createdAt = new Date(c.time)
  return direction === 'before'
    ? { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: c.id } }] }
    : { OR: [{ createdAt: { gt: createdAt } }, { createdAt, id: direction === 'start' ? { gte: c.id } : { gt: c.id } }] }
}

/** Keyset pages stay valid when a post at the page boundary is deleted. */
export async function discussionPage(discussionId: string, userId: string, query: PageQuery) {
  const limit = Number(query.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return invalid()
  const after = decode(query.after), before = decode(query.before), start = decode(query.start)
  if (query.latest !== undefined && query.latest !== 'true') return invalid()
  if ([after, before, start, query.latest].filter(Boolean).length > 1) return invalid()
  const blocked = new Set(await blockedIdsFor(userId))
  const where: Prisma.PostWhereInput = { discussionId, ...(blocked.size ? { authorId: { notIn: [...blocked] } } : {}) }
  const descending = !!before || query.latest === 'true'
  const range = after ? boundary(after, 'after') : before ? boundary(before, 'before') : start ? boundary(start, 'start') : {}
  const parentSelect = { id: true, parentId: true, discussionId: true, content: true, authorId: true, author: { select: userCardSelect } } as const
  const [rows, totalPosts, authors] = await Promise.all([
    prisma.post.findMany({ where: { ...where, ...range }, orderBy: [{ createdAt: descending ? 'desc' : 'asc' }, { id: descending ? 'desc' : 'asc' }], take: limit,
      select: { id: true, parentId: true, content: true, createdAt: true, editedAt: true, embed: true,
        attachmentUrl: true, attachmentName: true, attachmentType: true, attachmentSize: true,
        author: { select: userCardSelect }, reactions: { select: { emoji: true, userId: true } }, parent: { select: parentSelect } } }),
    prisma.post.count({ where }),
    prisma.post.groupBy({ by: ['authorId'], where, _count: { _all: true }, orderBy: { authorId: 'asc' } }),
  ])
  if (descending) rows.reverse()
  if (!rows.length && totalPosts > 0 && (after || before || start)) return discussionPage(discussionId, userId, { limit: String(limit), latest: 'true' })
  // Resolve only hidden ancestors of this page, never download the whole history.
  const parents = new Map(rows.flatMap(p => p.parent ? [[p.parent.id, p.parent] as const] : []))
  for (let depth = 0; depth < 32; depth++) {
    const missing = [...new Set([...parents.values()].filter(p => p.discussionId === discussionId && blocked.has(p.authorId) && p.parentId && !parents.has(p.parentId)).map(p => p.parentId!))]
    if (!missing.length) break
    const found = await prisma.post.findMany({ where: { discussionId, id: { in: missing } }, select: parentSelect })
    if (!found.length) break
    found.forEach(p => parents.set(p.id, p))
  }
  const visibleParent = (parentId: string | null) => {
    const seen = new Set<string>()
    while (parentId) {
      if (seen.has(parentId)) return null
      seen.add(parentId)
      const p = parents.get(parentId)
      if (!p || p.discussionId !== discussionId) return null
      if (!blocked.has(p.authorId)) return { id: p.id, content: p.content.slice(0, 240), author: p.author }
      parentId = p.parentId
    }
    return null
  }
  const first = rows[0], last = rows.at(-1)
  const [previous, next, participants] = await Promise.all([
    first ? prisma.post.findFirst({ where: { ...where, ...boundary({ time: first.createdAt.toISOString(), id: first.id }, 'before') }, select: { id: true } }) : null,
    last ? prisma.post.findFirst({ where: { ...where, ...boundary({ time: last.createdAt.toISOString(), id: last.id }, 'after') }, select: { id: true } }) : null,
    prisma.user.findMany({ where: { id: { in: authors.slice(0, 12).map(a => a.authorId) } }, select: userCardSelect }),
  ])
  return {
    totalPosts, participantCount: authors.length, participants,
    pageInfo: { hasPrevious: !!previous, hasNext: !!next, firstCursor: first ? encode(first) : null, lastCursor: last ? encode(last) : null },
    posts: rows.map(({ parent: _parent, reactions, embed, ...p }) => {
      const parent = visibleParent(p.parentId)
      return { ...p, parentId: parent?.id ?? null, parent,
        embed: embedForClient(embed),
        reactions: summarizeReactions(reactions.filter(r => !blocked.has(r.userId)), userId) }
    }),
  }
}
