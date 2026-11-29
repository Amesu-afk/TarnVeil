import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, type TestUser, uniqueUsername } from './helpers'

interface SearchResult {
  kind: 'post' | 'discussion'
  id: string
  serverId: string
  serverName: string
  discussionId: string
  text: string
}

describe('поиск по постам форума и обсуждениям', () => {
  let app: FastifyInstance
  let admin: TestUser
  let owner: TestUser
  let member: TestUser
  let outsider: TestUser
  let onboardingMember: TestUser
  let blockedAuthor: { id: string }
  let serverAId: string
  let serverBId: string
  let blockedDiscussionId: string
  let blockedPostId: string

  beforeAll(async () => {
    app = await makeApp()
    // test.db не сбрасывается между прогонами — фиксированный логин админа чистим заранее.
    await prisma.user.deleteMany({ where: { username: 'test-admin' } })
    admin = await registerUser(app, { username: 'test-admin' })
    await promoteToGlobalAdmin(admin)
    owner = await registerUser(app)
    member = await registerUser(app)
    outsider = await registerUser(app)
    onboardingMember = await registerUser(app)
    const blockedUsername = uniqueUsername('search-blocked')
    blockedAuthor = await prisma.user.create({
      data: { username: blockedUsername, usernameLower: blockedUsername.toLowerCase(), passwordHash: 'not-used' }
    })

    const createA = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Сервер А для поиска' }
    })
    serverAId = (createA.json() as { server: { id: string } }).server.id
    await prisma.membership.create({ data: { userId: member.id, serverId: serverAId } })
    const discussionA = await prisma.discussion.create({
      data: { serverId: serverAId, title: 'Обсуждение А', authorId: owner.id }
    })
    await prisma.post.create({
      data: { discussionId: discussionA.id, authorId: owner.id, content: 'Привет, это Тестовое сообщение для поиска' }
    })

    await prisma.membership.create({ data: { userId: blockedAuthor.id, serverId: serverAId } })
    const blockedDiscussion = await prisma.discussion.create({
      data: { serverId: serverAId, title: 'Заблокированное обсуждение', authorId: blockedAuthor.id }
    })
    blockedDiscussionId = blockedDiscussion.id
    await prisma.post.create({
      data: { discussionId: blockedDiscussion.id, authorId: blockedAuthor.id, content: 'Заблокированное содержимое' }
    })
    const visibleDiscussion = await prisma.discussion.create({
      data: { serverId: serverAId, title: 'Видимое обсуждение', authorId: owner.id }
    })
    const blockedPost = await prisma.post.create({
      data: { discussionId: visibleDiscussion.id, authorId: blockedAuthor.id, content: 'Заблокированный пост автора' }
    })
    blockedPostId = blockedPost.id
    await prisma.block.create({ data: { blockerId: member.id, blockedId: blockedAuthor.id } })

    const createB = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Сервер Б с онбордингом' }
    })
    serverBId = (createB.json() as { server: { id: string } }).server.id
    await prisma.server.update({ where: { id: serverBId }, data: { onboardingEnabled: true } })
    // rulesAccepted: false по умолчанию — участник ещё не прошёл онбординг
    await prisma.membership.create({ data: { userId: onboardingMember.id, serverId: serverBId } })
    const discussionB = await prisma.discussion.create({
      data: { serverId: serverBId, title: 'Обсуждение Б', authorId: owner.id }
    })
    await prisma.post.create({
      data: { discussionId: discussionB.id, authorId: owner.id, content: 'Скрытое содержимое сервера с онбордингом' }
    })
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('без токена — 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=тест' })
    expect(res.statusCode).toBe(401)
  })

  it('слишком короткий запрос — пустой результат, не ошибка', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=a', headers: authHeader(owner) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { results: SearchResult[] }).results).toEqual([])
  })

  it('участник сервера находит совпадение в посте', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=Тестовое', headers: authHeader(member) })
    expect(res.statusCode).toBe(200)
    const { results } = res.json() as { results: SearchResult[] }
    expect(results.some((r) => r.kind === 'post' && r.text.includes('Тестовое сообщение'))).toBe(true)
  })

  it('регистронезависимость: запрос в нижнем регистре находит кириллицу с большой буквы', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=тестовое', headers: authHeader(member) })
    expect(res.statusCode).toBe(200)
    const { results } = res.json() as { results: SearchResult[] }
    expect(results.some((r) => r.text.includes('Тестовое сообщение'))).toBe(true)
  })

  it('посторонний (не участник ни одного сервера) получает пустой результат на тот же запрос', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=Тестовое', headers: authHeader(outsider) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { results: SearchResult[] }).results).toEqual([])
  })

  it('блокировка автора скрывает его посты и обсуждения в поиске', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=Заблокирован', headers: authHeader(member) })
    expect(res.statusCode).toBe(200)
    const { results } = res.json() as { results: SearchResult[] }
    expect(results.some((r) => r.id === blockedPostId)).toBe(false)
    expect(results.some((r) => r.id === blockedDiscussionId)).toBe(false)
  })

  it('участник сервера с онбордингом, не принявший правила, не видит контент этого сервера', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=Скрытое', headers: authHeader(onboardingMember) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { results: SearchResult[] }).results).toEqual([])
  })

  it('глобальный админ видит контент сервера, в котором не состоит', async () => {
    const res = await app.inject({ method: 'GET', url: '/search?q=Тестовое', headers: authHeader(admin) })
    expect(res.statusCode).toBe(200)
    const { results } = res.json() as { results: SearchResult[] }
    expect(results.some((r) => r.serverId === serverAId)).toBe(true)
  })
})
