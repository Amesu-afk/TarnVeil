import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Правка своего сообщения в обсуждении сообщества. Раньше опечатку можно было только
// удалить и написать заново — с потерей ответов на этот пост и всех реакций.

describe('правка поста в обсуждении (PATCH /posts/:id)', () => {
  let app: FastifyInstance
  let author: TestUser
  let other: TestUser
  let serverId: string
  let discussionId: string
  let postId: string

  const addPost = async (content: string, user: TestUser) => {
    const res = await app.inject({
      method: 'POST',
      url: `/discussions/${discussionId}/posts`,
      headers: authHeader(user),
      payload: { content }
    })
    expect(res.statusCode).toBe(200)
    return res.json().post as { id: string; content: string; editedAt: string | null }
  }

  const edit = (id: string, content: string, user: TestUser) =>
    app.inject({ method: 'PATCH', url: `/posts/${id}`, headers: authHeader(user), payload: { content } })

  beforeAll(async () => {
    app = await makeApp()
    author = await registerUser(app)
    other = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(author),
      payload: { name: 'Сообщество с правками' }
    })
    serverId = created.json().id ?? created.json().server?.id
    await prisma.membership.create({ data: { userId: other.id, serverId, role: 'member' } })

    const discussion = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/discussions`,
      headers: authHeader(author),
      payload: { title: 'Тема для правок', content: 'Первое сообщение' }
    })
    discussionId = discussion.json().id ?? discussion.json().discussion?.id

    const p = await addPost('первая версия текста', author)
    postId = p.id
    expect(p.editedAt).toBeNull()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('автор правит свой пост, ответ содержит новый текст и отметку правки', async () => {
    const res = await edit(postId, '  вторая версия текста  ', author)
    expect(res.statusCode).toBe(200)
    const post = res.json().post as { content: string; editedAt: string | null; reactions: unknown[] }
    expect(post.content).toBe('вторая версия текста') // пробелы по краям срезаются
    expect(post.editedAt).not.toBeNull()
    expect(Array.isArray(post.reactions)).toBe(true)
  })

  it('правка видна при следующей загрузке треда', async () => {
    const res = await app.inject({ method: 'GET', url: `/discussions/${discussionId}`, headers: authHeader(author) })
    expect(res.statusCode).toBe(200)
    const posts = res.json().discussion.posts as { id: string; content: string; editedAt: string | null }[]
    const mine = posts.find((p) => p.id === postId)
    expect(mine?.content).toBe('вторая версия текста')
    expect(mine?.editedAt).not.toBeNull()
  })

  it('чужой пост не правится даже участником сообщества — 403', async () => {
    const res = await edit(postId, 'подмена текста', other)
    expect(res.statusCode).toBe(403)
    const check = await prisma.post.findUnique({ where: { id: postId }, select: { content: true } })
    expect(check?.content).toBe('вторая версия текста')
  })

  it('модератор сообщества тоже не может переписать чужой пост', async () => {
    await prisma.membership.update({
      where: { userId_serverId: { userId: other.id, serverId } },
      data: { role: 'moderator' }
    })
    const res = await edit(postId, 'модераторская правка', other)
    expect(res.statusCode).toBe(403)
  })

  it('пустой текст без вложения — 400, старый текст на месте', async () => {
    const res = await edit(postId, '   ', author)
    expect(res.statusCode).toBe(400)
    const check = await prisma.post.findUnique({ where: { id: postId }, select: { content: true } })
    expect(check?.content).toBe('вторая версия текста')
  })

  it('пост с вложением можно оставить совсем без текста', async () => {
    const withFile = await prisma.post.create({
      data: {
        discussionId,
        authorId: author.id,
        content: 'подпись к картинке',
        attachmentUrl: '/uploads/test-picture.png',
        attachmentName: 'test-picture.png',
        attachmentType: 'image/png',
        attachmentSize: 10
      },
      select: { id: true }
    })
    const res = await edit(withFile.id, '', author)
    expect(res.statusCode).toBe(200)
    expect(res.json().post.content).toBe('')
  })

  it('несуществующий пост — 404', async () => {
    const res = await edit('нет-такого-поста', 'текст', author)
    expect(res.statusCode).toBe(404)
  })

  it('замученному участнику править нельзя', async () => {
    const mine = await addPost('пост до мута', other)
    await prisma.punishment.create({
      data: {
        serverId,
        userId: other.id,
        moderatorId: author.id,
        type: 'mute',
        reason: 'тест',
        expiresAt: new Date(Date.now() + 3600_000)
      }
    })
    const res = await edit(mine.id, 'правка во время мута', other)
    expect(res.statusCode).toBe(403)
    await prisma.punishment.deleteMany({ where: { serverId, userId: other.id } })
  })
})
