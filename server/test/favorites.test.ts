import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

describe('избранное', () => {
  let app: FastifyInstance
  let userA: TestUser
  let userB: TestUser

  beforeAll(async () => {
    app = await makeApp()
    userA = await registerUser(app)
    userB = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('у нового пользователя избранное пусто', async () => {
    const res = await app.inject({ method: 'GET', url: '/favorites', headers: authHeader(userA) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { favorites: string[] }).favorites).toEqual([])
  })

  it('добавляет в избранное и отражает в списке', async () => {
    const add = await app.inject({ method: 'POST', url: `/favorites/${userB.id}`, headers: authHeader(userA) })
    expect(add.statusCode).toBe(200)

    const list = await app.inject({ method: 'GET', url: '/favorites', headers: authHeader(userA) })
    expect((list.json() as { favorites: string[] }).favorites).toEqual([userB.id])
  })

  it('повторное добавление идемпотентно (без дублей)', async () => {
    const add = await app.inject({ method: 'POST', url: `/favorites/${userB.id}`, headers: authHeader(userA) })
    expect(add.statusCode).toBe(200)

    const list = await app.inject({ method: 'GET', url: '/favorites', headers: authHeader(userA) })
    expect((list.json() as { favorites: string[] }).favorites).toEqual([userB.id])
  })

  it('чужое избранное не видно (нет утечки между пользователями)', async () => {
    const list = await app.inject({ method: 'GET', url: '/favorites', headers: authHeader(userB) })
    expect((list.json() as { favorites: string[] }).favorites).toEqual([])
  })

  it('убирает из избранного', async () => {
    const del = await app.inject({ method: 'DELETE', url: `/favorites/${userB.id}`, headers: authHeader(userA) })
    expect(del.statusCode).toBe(200)

    const list = await app.inject({ method: 'GET', url: '/favorites', headers: authHeader(userA) })
    expect((list.json() as { favorites: string[] }).favorites).toEqual([])
  })
})
