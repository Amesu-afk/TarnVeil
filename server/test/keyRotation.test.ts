import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  authHeader,
  closeApp,
  makeApp,
  prisma,
  promoteToGlobalAdmin,
  registerUser,
  TEST_PASSWORD,
  type TestUser
} from './helpers'

// Замена пары ключей — единственная необратимая операция в проекте: сообщения остаются
// в базе, но открывавший их приватный ключ исчезает отовсюду. 2026-07-29 это стоило
// живому аккаунту 128 сообщений. Здесь закрыты оба правила, которые обязан держать
// сервер: ротация требует явного согласия и никогда не выбрасывает прежнюю пару.
describe('ротация пары ключей E2EE', () => {
  let app: FastifyInstance
  let peer: TestUser

  const OLD_PUB = 'b2xkLXB1YmxpYy1rZXk='
  const OLD_PRIV = 'b2xkLWVuY3J5cHRlZC1wcml2YXRlLWtleQ=='
  const NEW_PUB = 'bmV3LXB1YmxpYy1rZXk='
  const NEW_PRIV = 'bmV3LWVuY3J5cHRlZC1wcml2YXRlLWtleQ=='

  beforeAll(async () => {
    app = await makeApp()
    peer = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  // Каждому случаю — свой аккаунт: удачная смена пароля поднимает sessionVersion и
  // обесценивает токен, так что общий пользователь ронял бы следующие тесты 401-м.
  async function ownerWithKeys(withHistory = true): Promise<TestUser> {
    const owner = await registerUser(app)
    await prisma.user.update({
      where: { id: owner.id },
      data: {
        pubKey: OLD_PUB,
        encPrivKey: OLD_PRIV,
        escrowEncPrivKey: 'ZXNjcm93LWNvcHk=',
        recoveryEncPrivKey: 'b3duLWNvZGU=',
        adminRecoveryEncPrivKey: 'aXNzdWVkLWNvZGU='
      }
    })
    if (withHistory) {
      await prisma.directMessage.create({
        data: { senderId: owner.id, recipientId: peer.id, content: 'e2e:v1:AAAA' }
      })
    }
    return owner
  }

  it('не меняет пару без явного согласия, если у аккаунта есть переписка', async () => {
    const owner = await ownerWithKeys()

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        newPassword: 'Another-password-77!',
        encPrivKey: NEW_PRIV,
        pubKey: NEW_PUB
      }
    })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({
      code: 'key_loss_confirmation_required',
      rescue: { hasEscrowBackup: true, hasRecoveryCode: true }
    })
    // Отказ обязан быть полным: ни пароль, ни ключи не тронуты.
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    expect(stored.pubKey).toBe(OLD_PUB)
    expect(stored.encPrivKey).toBe(OLD_PRIV)
    expect(await prisma.retiredKey.count({ where: { userId: owner.id } })).toBe(0)
  })

  it('с согласием меняет пару и складывает прежнюю в архив со всеми обёртками', async () => {
    const owner = await ownerWithKeys()

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        newPassword: TEST_PASSWORD,
        encPrivKey: NEW_PRIV,
        pubKey: NEW_PUB,
        escrowEncPrivKey: 'bmV3LWVzY3Jvdw==',
        confirmKeyLoss: true
      }
    })
    expect(res.statusCode).toBe(200)

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    expect(stored.pubKey).toBe(NEW_PUB)
    expect(stored.encPrivKey).toBe(NEW_PRIV)
    // Коды закрывают ПРЕЖНИЙ приватный ключ — на новой паре им не место.
    expect(stored.recoveryEncPrivKey).toBeNull()
    expect(stored.adminRecoveryEncPrivKey).toBeNull()

    const retired = await prisma.retiredKey.findMany({ where: { userId: owner.id } })
    expect(retired).toHaveLength(1)
    expect(retired[0]).toMatchObject({
      pubKey: OLD_PUB,
      encPrivKey: OLD_PRIV,
      escrowEncPrivKey: 'ZXNjcm93LWNvcHk=',
      recoveryEncPrivKey: 'b3duLWNvZGU=',
      adminRecoveryEncPrivKey: 'aXNzdWVkLWNvZGU='
    })
  })

  it('обычная перешифровка под новый пароль ротацией не считается', async () => {
    const owner = await ownerWithKeys()

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        newPassword: TEST_PASSWORD,
        encPrivKey: 'cmV3cmFwcGVkLXNhbWUta2V5',
        pubKey: OLD_PUB // тот же открытый ключ — пара не менялась
      }
    })

    expect(res.statusCode).toBe(200)
    expect(await prisma.retiredKey.count({ where: { userId: owner.id } })).toBe(0)
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    // Коды остаются рабочими: они закрывают тот же самый приватный ключ.
    expect(stored.recoveryEncPrivKey).toBe('b3duLWNvZGU=')
  })

  // Сброс пароля человеку без единой копии ключа — почти гарантированная потеря
  // переписки: временный пароль прежний ключ не открывает, а на новом устройстве
  // клиенту остаётся только создать новую пару. Правильный ход — не сбрасывать, а
  // попросить его один раз войти: копия создастся сама.
  describe('сброс пароля для аккаунта без копий ключа', () => {
    let adminUser: TestUser

    beforeAll(async () => {
      adminUser = await registerUser(app)
      await promoteToGlobalAdmin(adminUser)
    })

    async function keylessVictim(): Promise<TestUser> {
      const victim = await registerUser(app)
      await prisma.user.update({
        where: { id: victim.id },
        data: {
          pubKey: OLD_PUB,
          encPrivKey: OLD_PRIV,
          escrowEncPrivKey: null,
          recoveryEncPrivKey: null,
          adminRecoveryEncPrivKey: null
        }
      })
      await prisma.directMessage.create({
        data: { senderId: victim.id, recipientId: peer.id, content: 'e2e:v1:AAAA' }
      })
      return victim
    }

    it('отказывает и объясняет, что делать вместо сброса', async () => {
      const victim = await keylessVictim()
      const res = await app.inject({
        method: 'POST',
        url: `/admin/users/${victim.id}/reset-password`,
        headers: authHeader(adminUser),
        payload: { temporaryPassword: 'Temporary-reset-42!' }
      })

      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ code: 'no_key_backup' })
      // Отказ обязан быть полным: пароль не тронут, сессии живы.
      const stored = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })
      expect(stored.mustChangePassword).toBe(false)
    })

    it('выполняет сброс, если администратор подтвердил потерю', async () => {
      const victim = await keylessVictim()
      const res = await app.inject({
        method: 'POST',
        url: `/admin/users/${victim.id}/reset-password`,
        headers: authHeader(adminUser),
        payload: { temporaryPassword: 'Temporary-reset-42!', confirmHistoryLoss: true }
      })

      expect(res.statusCode).toBe(200)
      const stored = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })
      expect(stored.mustChangePassword).toBe(true)
    })

    it('не мешает сбросу, когда копия ключа есть', async () => {
      const victim = await keylessVictim()
      await prisma.user.update({
        where: { id: victim.id },
        data: { escrowEncPrivKey: 'ZXNjcm93LWNvcHk=' }
      })

      const res = await app.inject({
        method: 'POST',
        url: `/admin/users/${victim.id}/reset-password`,
        headers: authHeader(adminUser),
        payload: { temporaryPassword: 'Temporary-reset-42!' }
      })
      expect(res.statusCode).toBe(200)
    })
  })

  it('отдаёт владельцу отставные пары, чтобы он мог поднять старую переписку', async () => {
    const owner = await ownerWithKeys(false)
    await prisma.retiredKey.create({
      data: { userId: owner.id, pubKey: OLD_PUB, encPrivKey: OLD_PRIV, recoveryEncPrivKey: 'b3duLWNvZGU=' }
    })

    const res = await app.inject({ method: 'GET', url: '/keys/retired', headers: authHeader(owner) })
    expect(res.statusCode).toBe(200)
    const { retired } = res.json() as {
      retired: { pubKey: string; encPrivKey: string; recoveryEncPrivKey: string | null }[]
    }
    expect(retired).toHaveLength(1)
    expect(retired[0]).toMatchObject({
      pubKey: OLD_PUB,
      encPrivKey: OLD_PRIV,
      recoveryEncPrivKey: 'b3duLWNvZGU='
    })
  })
})
