import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Непрочитанное в обсуждениях сообществ. Раньше оно жило ТОЛЬКО в памяти вкладки
// (копилось из сокет-события discussion_activity), поэтому после перезагрузки страницы
// «новое» исчезало молча — человек не узнавал, что в его сообществе кто-то писал, пока
// приложение было закрыто. Теперь отсчёт ведётся от ReadState, как у лички.

describe('непрочитанное в обсуждениях переживает перезагрузку', () => {
  let app: FastifyInstance
  let author: TestUser
  let reader: TestUser
  let serverId: string
  let discussionId: string

  const unread = async (user: TestUser) => {
    const res = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    return res.json().discussions as Record<string, { serverId: string; title: string; count: number }>
  }

  const post = (content: string, user: TestUser) =>
    app.inject({
      method: 'POST',
      url: `/discussions/${discussionId}/posts`,
      headers: authHeader(user),
      payload: { content },
    })

  beforeAll(async () => {
    app = await makeApp()
    author = await registerUser(app)
    reader = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(author),
      payload: { name: 'Тестовое сообщество' },
    })
    serverId = created.json().id ?? created.json().server?.id
    await prisma.membership.create({ data: { userId: reader.id, serverId, role: 'member' } })

    const discussion = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/discussions`,
      headers: authHeader(author),
      payload: { title: 'О чём-то важном', content: 'Первое сообщение' },
    })
    discussionId = discussion.json().id ?? discussion.json().discussion?.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('новое сообщение в обсуждении видно из свежей загрузки', async () => {
    expect((await post('а вот и новость', author)).statusCode).toBeLessThan(300)

    const found = (await unread(reader))[discussionId]
    expect(found).toBeTruthy()
    // Название нужно колокольчику: там строка называет тему, а не просто «где-то новое»
    expect(found.title).toBe('О чём-то важном')
    expect(found.serverId).toBe(serverId)
  })

  it('своё же сообщение непрочитанным не считается', async () => {
    const before = (await unread(author))[discussionId]
    expect(before).toBeUndefined()
  })

  it('после отметки о прочтении счётчик гаснет', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/read',
      headers: authHeader(reader),
      payload: { kind: 'discussion', refId: discussionId },
    })
    expect(res.statusCode).toBe(200)
    expect((await unread(reader))[discussionId]).toBeUndefined()
  })

  it('следующее сообщение снова зажигает счётчик — с единицы, а не с накопленного', async () => {
    await post('ещё одно', author)
    expect((await unread(reader))[discussionId]?.count).toBe(1)
    await post('и ещё', author)
    expect((await unread(reader))[discussionId]?.count).toBe(2)
  })

  it('новичок не получает всю историю сообщества как непрочитанное', async () => {
    // Он вступает ПОСЛЕ всего написанного выше: отсчёт ведётся от вступления, иначе
    // человек, зайдя в живое сообщество, сразу увидел бы сотни «новых» тем.
    const newcomer = await registerUser(app)
    await prisma.membership.create({ data: { userId: newcomer.id, serverId, role: 'member' } })
    expect(await unread(newcomer)).toEqual({})

    await post('вот теперь при нём', author)
    expect((await unread(newcomer))[discussionId]?.count).toBe(1)
  })

  it('чужое сообщество не подсматривается', async () => {
    const outsider = await registerUser(app)
    expect(await unread(outsider)).toEqual({})
  })

  it('вид записи проверяется: мусорный kind отвергается', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/read',
      headers: authHeader(reader),
      payload: { kind: 'что-то своё', refId: discussionId },
    })
    expect(res.statusCode).toBe(400)
  })
})
