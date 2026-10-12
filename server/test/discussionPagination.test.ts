import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

type Page = { discussion: { totalPosts: number; participantCount: number; posts: { id: string; parentId: string | null; parent: { id: string; content: string } | null }[]; pageInfo: { hasPrevious: boolean; hasNext: boolean; firstCursor: string; lastCursor: string } } }
describe('discussion keyset pages', () => {
  let app: FastifyInstance, owner: TestUser, hidden: TestUser, outsider: TestUser, serverId: string, discussionId: string
  const prefix = randomUUID(), time = new Date('2026-01-01T00:00:00.000Z')
  const idAt = (n: number) => `${prefix}-${String(n).padStart(5, '0')}`
  const get = (query = 'limit=100', user = owner, id = discussionId) => app.inject({ method: 'GET', url: `/discussions/${id}?${query}`, headers: authHeader(user) })
  beforeAll(async () => {
    app = await makeApp(); owner = await registerUser(app); hidden = await registerUser(app); outsider = await registerUser(app)
    const server = await prisma.server.create({ data: { name: 'Paged QA', ownerId: owner.id, memberships: { create: [{ userId: owner.id }, { userId: hidden.id }] } } })
    serverId = server.id
    const disc = await prisma.discussion.create({ data: { serverId, title: '2001 posts', authorId: owner.id } }); discussionId = disc.id
    await prisma.post.createMany({ data: Array.from({ length: 2001 }, (_, n) => ({ id: idAt(n), discussionId, authorId: owner.id, content: `Post ${n}`, createdAt: time })) })
    await prisma.post.update({ where: { id: idAt(100) }, data: { parentId: idAt(0) } })
  })
  afterAll(async () => {
    await prisma.server.delete({ where: { id: serverId } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, hidden.id, outsider.id] } } })
    await closeApp(app)
  })

  it('reads all 2001 posts once even when every timestamp is equal', async () => {
    let query = 'limit=100'; const ids: string[] = []; let pages = 0
    for (;;) {
      const response = await get(query); expect(response.statusCode).toBe(200)
      const d = (response.json() as Page).discussion; pages++
      expect(d.posts.length).toBeLessThanOrEqual(100); expect(d.totalPosts).toBe(2001); expect(d.participantCount).toBe(1)
      ids.push(...d.posts.map(p => p.id))
      if (!d.pageInfo.hasNext) break
      query = `limit=100&after=${d.pageInfo.lastCursor}`
      expect(pages).toBeLessThan(22)
    }
    expect(pages).toBe(21); expect(ids).toEqual(Array.from({ length: 2001 }, (_, n) => idAt(n)))
  })
  it('navigates back, refreshes the same page and includes a reply to an earlier page', async () => {
    const first = (await get()).json() as Page
    const second = (await get(`limit=100&after=${first.discussion.pageInfo.lastCursor}`)).json() as Page
    expect(second.discussion.posts[0]).toMatchObject({ id: idAt(100), parentId: idAt(0), parent: { id: idAt(0), content: 'Post 0' } })
    const back = (await get(`limit=100&before=${second.discussion.pageInfo.firstCursor}`)).json() as Page
    expect(back.discussion.posts.map(p => p.id)).toEqual(first.discussion.posts.map(p => p.id))
    const refreshed = (await get(`limit=100&start=${second.discussion.pageInfo.firstCursor}`)).json() as Page
    expect(refreshed.discussion.posts.map(p => p.id)).toEqual(second.discussion.posts.map(p => p.id))
    expect((await get('limit=100&latest=true')).json().discussion.posts.at(-1).id).toBe(idAt(2000))
  })
  it('keeps a cursor valid after deleting its post and recovers an empty final page', async () => {
    const first = (await get()).json() as Page
    await prisma.post.delete({ where: { id: idAt(99) } })
    const next = (await get(`limit=100&after=${first.discussion.pageInfo.lastCursor}`)).json() as Page
    expect(next.discussion.posts[0].id).toBe(idAt(100))
    const tail = (await get(`limit=1&latest=true`)).json() as Page
    await prisma.post.delete({ where: { id: idAt(2000) } })
    const recovered = (await get(`limit=1&start=${tail.discussion.pageInfo.firstCursor}`)).json() as Page
    expect(recovered.discussion.posts[0].id).toBe(idAt(1999))
  })
  it('hides blocked posts and reactions and reparents visible replies without leaking a foreign parent', async () => {
    await prisma.block.create({ data: { blockerId: owner.id, blockedId: hidden.id } })
    const disc = await prisma.discussion.create({ data: { serverId, title: 'Blocks', authorId: owner.id } })
    const root = await prisma.post.create({ data: { discussionId: disc.id, authorId: owner.id, content: 'Visible root' } })
    const secret = await prisma.post.create({ data: { discussionId: disc.id, authorId: hidden.id, content: 'Hidden secret', parentId: root.id } })
    const reply = await prisma.post.create({ data: { discussionId: disc.id, authorId: owner.id, content: 'Visible reply', parentId: secret.id } })
    await prisma.reaction.create({ data: { postId: reply.id, userId: hidden.id, emoji: '👍' } })
    const foreign = await prisma.post.create({ data: { discussionId, authorId: owner.id, content: 'Foreign secret' } })
    const cross = await prisma.post.create({ data: { discussionId: disc.id, authorId: owner.id, content: 'Cross reply', parentId: foreign.id } })
    const response = await get('limit=1&latest=true', owner, disc.id)
    expect(response.body).not.toContain('Hidden secret'); expect(response.body).not.toContain('Foreign secret')
    const d = response.json().discussion
    expect(d.totalPosts).toBe(3); expect(d.participantCount).toBe(1); expect(d.posts[0]).toMatchObject({ id: cross.id, parentId: null, parent: null })
    const visible = (await get('limit=100', owner, disc.id)).json().discussion.posts
    expect(visible.find((p: { id: string }) => p.id === reply.id)).toMatchObject({ parentId: root.id, parent: { id: root.id }, reactions: [] })
  })
  it('checks access before querying posts and rejects malformed or oversized pages', async () => {
    const spy = vi.spyOn(prisma.post, 'findMany')
    expect((await get('limit=100', outsider)).statusCode).toBe(403)
    expect(spy).not.toHaveBeenCalled(); spy.mockRestore()
    for (const query of ['limit=0', 'limit=101', 'limit=no', 'limit=100&after=broken', 'limit=100&latest=wrong', 'limit=100&latest=true&start=broken']) expect((await get(query)).statusCode).toBe(400)
    expect((await get('limit=100', owner, 'missing')).statusCode).toBe(404)
  })
  it('rejects replies to a post from another discussion or to a blocked author', async () => {
    const foreign = await prisma.discussion.create({ data: { serverId, title: 'Another topic', authorId: hidden.id, posts: { create: { content: 'Hidden parent', authorId: hidden.id } } }, include: { posts: true } })
    const reply = (parentId: unknown, id = discussionId) => app.inject({ method: 'POST', url: `/discussions/${id}/posts`, headers: authHeader(owner), payload: { content: 'Invalid reply', parentId } })
    expect((await reply(foreign.posts[0].id)).statusCode).toBe(400)
    expect((await reply(123)).statusCode).toBe(400)
    expect((await reply(foreign.posts[0].id, foreign.id)).statusCode).toBe(403)
    expect(await prisma.post.count({ where: { discussionId, content: 'Invalid reply' } })).toBe(0)
  })
})
