import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('создание сообщества со стартовым текстовым каналом', () => {
  let app: FastifyInstance
  let owner: TestUser
  let serverId: string | undefined

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
  })

  afterAll(async () => {
    if (serverId) await prisma.server.delete({ where: { id: serverId } })
    if (owner) await prisma.user.delete({ where: { id: owner.id } })
    await closeApp(app)
  })

  it('сразу открывает владельцу пустой общий чат без голосовых комнат', async () => {
    const created = await app.inject({
      method: 'POST', url: '/servers', headers: authHeader(owner),
      payload: { name: '  Новое сообщество  ' }
    })
    expect(created.statusCode).toBe(201)
    const server = created.json().server as { id: string; name: string; isDiscoverable: boolean; channels: unknown[] }
    serverId = server.id
    expect(server.name).toBe('Новое сообщество')
    expect(server.isDiscoverable).toBe(false)
    expect(server.channels).toEqual([])

    const listed = await app.inject({
      method: 'GET', url: `/servers/${serverId}/discussions`, headers: authHeader(owner)
    })
    expect(listed.statusCode).toBe(200)
    const discussions = listed.json().discussions as Array<{
      id: string; title: string; posts: number; preview: string; author: { id: string }
    }>
    expect(discussions).toHaveLength(1)
    expect(discussions[0]).toMatchObject({
      title: 'Общий чат', posts: 0, preview: '', author: { id: owner.id }
    })

    const sent = await app.inject({
      method: 'POST', url: `/discussions/${discussions[0].id}/posts`, headers: authHeader(owner),
      payload: { content: 'Первое сообщение' }
    })
    expect(sent.statusCode).toBe(200)
    const opened = await app.inject({
      method: 'GET', url: `/discussions/${discussions[0].id}`, headers: authHeader(owner)
    })
    expect(opened.statusCode).toBe(200)
    expect(opened.json().discussion.posts).toHaveLength(1)
    expect(opened.json().discussion.posts[0]).toMatchObject({
      content: 'Первое сообщение', author: { id: owner.id }
    })

    const openedCommunity = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverId}`,
      headers: authHeader(owner),
      payload: { isDiscoverable: true }
    })
    expect(openedCommunity.statusCode).toBe(200)
    expect((openedCommunity.json() as { server: { isDiscoverable: boolean } }).server.isDiscoverable).toBe(true)
  })
})
