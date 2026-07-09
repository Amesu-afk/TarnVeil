import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from './helpers'
import { resolveRoleMentionTargets } from '../src/lib/roleMentions'

// Хелпер ходит в БД напрямую, Fastify ему не нужен — но prisma в конце отсоединяем,
// иначе на Windows файловый хендл SQLite мешает следующему тестовому файлу (см. helpers.ts).

describe('resolveRoleMentionTargets — кого уведомлять по <@&роль>', () => {
  const suffix = randomUUID().slice(0, 8)
  let serverId = ''
  let ownerId = ''
  let adminId = ''
  let modId = ''
  let memberId = ''

  beforeAll(async () => {
    const mkUser = (name: string) =>
      prisma.user.create({ data: { username: `${name}_${suffix}`, passwordHash: 'не-важен' } })
    const owner = await mkUser('owner')
    const admin = await mkUser('admin')
    const mod = await mkUser('mod')
    const member = await mkUser('member')
    ownerId = owner.id
    adminId = admin.id
    modId = mod.id
    memberId = member.id

    const server = await prisma.server.create({ data: { name: `roles_${suffix}`, ownerId } })
    serverId = server.id
    // Владелец членства не имеет нарочно: его упоминание идёт по Server.ownerId, не по роли
    await prisma.membership.create({ data: { userId: adminId, serverId, role: 'admin' } })
    await prisma.membership.create({ data: { userId: modId, serverId, role: 'moderator' } })
    await prisma.membership.create({ data: { userId: memberId, serverId, role: 'member' } })
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('одна известная роль → только её носители', async () => {
    const targets = await resolveRoleMentionTargets(serverId, ownerId, new Set(['admin']))
    expect(targets).toEqual(new Set([adminId]))
  })

  it('несколько известных ролей → объединение носителей', async () => {
    const targets = await resolveRoleMentionTargets(serverId, ownerId, new Set(['admin', 'moderator']))
    expect(targets).toEqual(new Set([adminId, modId]))
  })

  it('НЕИЗВЕСТНАЯ роль → никто (а не все участники сервера)', async () => {
    // Регресс: пустой фильтр по ролям раньше давал выборку всех участников — пуш-спам
    const targets = await resolveRoleMentionTargets(serverId, ownerId, new Set(['всякаячушь']))
    expect(targets.size).toBe(0)
  })

  it('owner → только владелец сервера', async () => {
    const targets = await resolveRoleMentionTargets(serverId, ownerId, new Set(['owner']))
    expect(targets).toEqual(new Set([ownerId]))
  })

  it('owner + неизвестная роль → всё ещё только владелец', async () => {
    const targets = await resolveRoleMentionTargets(serverId, ownerId, new Set(['owner', 'xyz']))
    expect(targets).toEqual(new Set([ownerId]))
  })
})
