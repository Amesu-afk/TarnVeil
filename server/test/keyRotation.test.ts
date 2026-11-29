import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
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

  let ownerAccount: TestUser
  let ownerHash: string

  beforeAll(async () => {
    app = await makeApp()
    // Ровно три регистрации на файл: /auth/register держит 5 за 5 минут на инстанс
    // (см. helpers.ts). Дальше состояние сбрасывается через Prisma, а свежий токен
    // берётся через /auth/login — там лимит куда мягче.
    peer = await registerUser(app)
    ownerAccount = await registerUser(app)
    ownerHash = (await prisma.user.findUniqueOrThrow({ where: { id: ownerAccount.id } })).passwordHash
  })

  afterAll(async () => {
    await closeApp(app)
  })

  async function loginAs(user: TestUser): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: user.username, password: TEST_PASSWORD }
    })
    if (res.statusCode !== 200) throw new Error(`login ${user.username}: ${res.statusCode} ${res.body}`)
    return (res.json() as { token: string }).token
  }

  // Возвращает аккаунт в исходное состояние БЕЗ входа. Отдельно от ownerWithKeys:
  // админским тестам токен жертвы не нужен вовсе, а лишние /auth/login упираются
  // в лимит попыток и роняют соседние тесты.
  async function ownerState(opts: { history?: boolean; backups?: boolean } = {}): Promise<void> {
    const { history = true, backups = true } = opts
    await prisma.retiredKey.deleteMany({ where: { userId: ownerAccount.id } })
    await prisma.masterKeyWrapper.deleteMany({ where: { userId: ownerAccount.id } })
    await prisma.user.update({
      where: { id: ownerAccount.id },
      data: {
        passwordHash: ownerHash,
        mustChangePassword: false,
        pubKey: OLD_PUB,
        encPrivKey: OLD_PRIV,
        escrowEncPrivKey: backups ? 'ZXNjcm93LWNvcHk=' : null,
        recoveryEncPrivKey: backups ? 'b3duLWNvZGU=' : null,
        recoveryCodeHash: null,
        adminRecoveryEncPrivKey: backups ? 'aXNzdWVkLWNvZGU=' : null,
        adminRecoveryCodeSealed: null,
        adminRecoveryCodeHash: null,
        mkEncPrivKey: null,
        mkVersion: 0
      }
    })
    if (history) {
      await prisma.directMessage.create({
        data: { senderId: ownerAccount.id, recipientId: peer.id, content: 'e2e:v1:' + Buffer.alloc(28).toString('base64') }
      })
    } else {
      await prisma.directMessage.deleteMany({ where: { senderId: ownerAccount.id } })
    }
  }

  // То же самое плюс свежий токен: удачная смена пароля поднимает sessionVersion,
  // и прежний токен после неё уже ничего не значит.
  async function ownerWithKeys(opts: { history?: boolean; backups?: boolean } = {}): Promise<TestUser> {
    await ownerState(opts)
    return { ...ownerAccount, token: await loginAs(ownerAccount) }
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
    await prisma.user.update({
      where: { id: owner.id },
      data: { recoveryCodeHash: 'own-code-hash', adminRecoveryCodeHash: 'admin-code-hash' }
    })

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
    expect(stored.recoveryCodeHash).toBeNull()
    expect(stored.adminRecoveryEncPrivKey).toBeNull()
    expect(stored.adminRecoveryCodeHash).toBeNull()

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

    // Тот же переиспользуемый аккаунт, но без единой копии ключа.
    const keylessVictim = () => ownerWithKeys({ backups: false })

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

    // Возврат ключа привязан к КОНКРЕТНОМУ сбросу. Иначе второй сброс, случившийся
    // между выдачей временного пароля и возвратом ключа, оставлял ключ закрытым
    // паролем, которого уже ни у кого нет, — и человек терял историю на ровном месте.
    describe('возврат ключа после сброса', () => {
      const resetOnce = async (victim: TestUser, password: string) => {
        const res = await app.inject({
          method: 'POST',
          url: `/admin/users/${victim.id}/reset-password`,
          headers: authHeader(adminUser),
          payload: { temporaryPassword: password }
        })
        expect(res.statusCode).toBe(200)
        return res.json() as { keyRestoreToken: string }
      }

      it('принимает ключ по токену своего сброса и гасит токен', async () => {
        await ownerState({ history: false })
        const victim = ownerAccount
        const { keyRestoreToken } = await resetOnce(victim, 'Temporary-reset-42!')
        expect(keyRestoreToken).toBeTruthy()

        const ok = await app.inject({
          method: 'POST',
          url: `/admin/users/${victim.id}/restore-key`,
          headers: authHeader(adminUser),
          payload: { encPrivKey: 'dm9zc3Rhbm92bGVubnlq', keyRestoreToken }
        })
        expect(ok.statusCode).toBe(200)
        const stored = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })
        expect(stored.encPrivKey).toBe('dm9zc3Rhbm92bGVubnlq')
        expect(stored.keyRestoreToken).toBeNull()

        // Повторный возврат тем же токеном уже ничего не меняет.
        const again = await app.inject({
          method: 'POST',
          url: `/admin/users/${victim.id}/restore-key`,
          headers: authHeader(adminUser),
          payload: { encPrivKey: 'cG92dG9ybnlq', keyRestoreToken }
        })
        expect(again.statusCode).toBe(409)
        const after = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })
        expect(after.encPrivKey).toBe('dm9zc3Rhbm92bGVubnlq')
      })

      it('отказывает, если пароль сбросили заново', async () => {
        await ownerState({ history: false })
        const victim = ownerAccount
        const first = await resetOnce(victim, 'Temporary-reset-42!')
        await resetOnce(victim, 'Temporary-reset-77!')

        const res = await app.inject({
          method: 'POST',
          url: `/admin/users/${victim.id}/restore-key`,
          headers: authHeader(adminUser),
          payload: { encPrivKey: 'dXN0YXJldnNoaWo=', keyRestoreToken: first.keyRestoreToken }
        })
        expect(res.statusCode).toBe(409)
        expect(res.json()).toMatchObject({ code: 'stale_key_restore' })
        // Ключ остался прежним: лучше отказ, чем ключ под паролем, которого уже нет.
        const stored = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })
        expect(stored.encPrivKey).toBe(OLD_PRIV)
      })
    })
  })

  // Индирекция через Master Key: пароль оборачивает его, а не данные. Поэтому смена
  // пароля обязана переворачивать ровно одну обёртку, не касаясь ключа переписки.
  describe('Master Key', () => {
    it('смена пароля переворачивает обёртку и не трогает ключ переписки', async () => {
      const owner = await ownerWithKeys()
      await prisma.user.update({
        where: { id: owner.id },
        data: {
          mkEncPrivKey: 'bWFzdGVyLXdyYXBwZWQtcHJpdg==',
          mkVersion: 1,
          keyWrappers: {
            create: [
              { kind: 'password', ciphertext: 'cGFzc3dvcmQtd3JhcHBlcg==' },
              { kind: 'escrow', ciphertext: 'ZXNjcm93LXdyYXBwZXI=' }
            ]
          }
        }
      })

      const res = await app.inject({
        method: 'POST',
        url: '/auth/change-password',
        headers: authHeader(owner),
        payload: {
          currentPassword: TEST_PASSWORD,
          newPassword: 'Yet-another-pass-31!',
          encPrivKey: 'cmV3cmFwcGVkLWxlZ2FjeQ==',
          pubKey: OLD_PUB, // тот же открытый ключ — ротации нет
          umkPassword: 'bmV3LXBhc3N3b3JkLXdyYXBwZXI='
        }
      })
      expect(res.statusCode).toBe(200)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
        include: { keyWrappers: true }
      })
      // Ключ переписки под Master Key не менялся — сообщения перешифровывать не надо.
      expect(stored.mkEncPrivKey).toBe('bWFzdGVyLXdyYXBwZWQtcHJpdg==')
      expect(stored.pubKey).toBe(OLD_PUB)
      const byKind = Object.fromEntries(stored.keyWrappers.map((w) => [w.kind, w.ciphertext]))
      expect(byKind.password).toBe('bmV3LXBhc3N3b3JkLXdyYXBwZXI=')
      // Прочие обёртки живы: они закрывают тот же Master Key.
      expect(byKind.escrow).toBe('ZXNjcm93LXdyYXBwZXI=')
      expect(await prisma.retiredKey.count({ where: { userId: owner.id } })).toBe(0)
    })

    it('при ротации пары Master Key и его обёртки удаляются', async () => {
      const owner = await ownerWithKeys()
      await prisma.user.update({
        where: { id: owner.id },
        data: {
          mkEncPrivKey: 'bWFzdGVyLXdyYXBwZWQtcHJpdg==',
          mkVersion: 1,
          keyWrappers: { create: [{ kind: 'password', ciphertext: 'cGFzc3dvcmQtd3JhcHBlcg==' }] }
        }
      })

      const res = await app.inject({
        method: 'POST',
        url: '/auth/change-password',
        headers: authHeader(owner),
        payload: {
          currentPassword: TEST_PASSWORD,
          newPassword: 'Rotate-me-77!',
          encPrivKey: NEW_PRIV,
          pubKey: NEW_PUB,
          confirmKeyLoss: true
        }
      })
      expect(res.statusCode).toBe(200)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
        include: { keyWrappers: true }
      })
      // Master Key закрывал прежний ключ переписки — на новой паре он бы открывался
      // в ключ от мёртвой пары, поэтому обязан быть удалён целиком.
      expect(stored.mkEncPrivKey).toBeNull()
      expect(stored.mkVersion).toBe(0)
      expect(stored.keyWrappers).toHaveLength(0)
      expect(await prisma.retiredKey.count({ where: { userId: owner.id } })).toBe(1)
    })

    // Смена пароля без ключевого материала оставила бы обе обёртки — и encPrivKey, и
    // Master Key — закрытыми ПРЕЖНИМ паролём: человек сменил бы пароль и молча потерял
    // переписку на всех остальных устройствах. Сервер обязан отказать сам, не полагаясь
    // на добросовестность сборки клиента.
    it('не принимает смену пароля без перешифрованного ключа', async () => {
      const owner = await ownerWithKeys({ history: false })
      const res = await app.inject({
        method: 'POST',
        url: '/auth/change-password',
        headers: authHeader(owner),
        payload: { currentPassword: TEST_PASSWORD, newPassword: 'Bez-klyucha-55!' }
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ code: 'key_payload_required' })

      // Пароль не тронут: иначе отказ сам по себе выбил бы человека из аккаунта.
      const stored = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
      expect(stored.passwordHash).toBe(ownerHash)
      expect(stored.encPrivKey).toBe(OLD_PRIV)
    })

    // Своя учётка на оба reset-теста: они не меняют пароль, поэтому свежий токен им не
    // нужен, а лишние /auth/login упирались бы в лимит попыток и роняли соседние тесты.
    let mkOwner: TestUser
    beforeAll(async () => {
      mkOwner = await registerUser(app)
      await prisma.user.update({
        where: { id: mkOwner.id },
        data: {
          pubKey: OLD_PUB,
          encPrivKey: OLD_PRIV,
          escrowEncPrivKey: 'ZXNjcm93LWNvcHk=',
          recoveryEncPrivKey: 'b3duLWNvZGU='
        }
      })
    })

    // Каждый reset-тест сам расставляет исходные обёртки, поэтому начинать обязан с чистого
    // листа — иначе порядок тестов решал бы, упрётся ли create в уникальность (userId, kind).
    beforeEach(async () => {
      if (mkOwner) await prisma.masterKeyWrapper.deleteMany({ where: { userId: mkOwner.id } })
    })

    // После административного восстановления ключ переписки поднимается из encPrivKey,
    // а Master Key остаётся закрытым забытым паролём. Клиент пересобирает его вокруг того
    // же ключа переписки и присылает reset — прежние обёртки открывают уже мёртвый Master
    // Key, и оставлять их значит копить мусор в переборе при каждом входе.
    it('reset заменяет ключ переписки под Master Key и сносит прежние обёртки', async () => {
      const owner = mkOwner
      await prisma.user.update({
        where: { id: owner.id },
        data: {
          mkEncPrivKey: 'c3RhcmFqYS1vYmVydGth',
          mkVersion: 1,
          keyWrappers: {
            create: [
              { kind: 'password', ciphertext: 'c3RhcnlqLXBhcm9s' },
              { kind: 'recovery_code', ciphertext: 'c3RhcnlqLWtvZA==' }
            ]
          }
        }
      })

      const res = await app.inject({
        method: 'POST',
        url: '/keys/master',
        headers: authHeader(owner),
        payload: {
          currentPassword: TEST_PASSWORD,
          expectedMkVersion: 1,
          mkEncPrivKey: 'bm92YWphLW9iZXJ0a2E=',
          wrappers: [{ kind: 'password', ciphertext: 'bm92eWotcGFyb2w=' }],
          reset: true
        }
      })
      expect(res.statusCode).toBe(200)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
        include: { keyWrappers: true }
      })
      expect(stored.mkEncPrivKey).toBe('bm92YWphLW9iZXJ0a2E=')
      expect(stored.mkVersion).toBe(2)
      // Ровно одна обёртка — прежние две закрывали Master Key, которого больше нет.
      expect(stored.keyWrappers.map((w) => w.kind)).toEqual(['password'])
      expect(stored.keyWrappers[0].ciphertext).toBe('bm92eWotcGFyb2w=')
      // Прямые копии ключа переписки живут отдельно от Master Key и обязаны пережить
      // пересборку: иначе она отбирала бы у человека пути назад, а не добавляла их.
      expect(stored.recoveryEncPrivKey).toBe('b3duLWNvZGU=')
      expect(stored.escrowEncPrivKey).toBe('ZXNjcm93LWNvcHk=')
    })

    it('reset без нового ключа переписки отклоняется', async () => {
      const owner = mkOwner
      await prisma.user.update({
        where: { id: owner.id },
        data: {
          mkEncPrivKey: 'c3RhcmFqYS1vYmVydGth',
          mkVersion: 1,
          keyWrappers: { create: [{ kind: 'password', ciphertext: 'c3RhcnlqLXBhcm9s' }] }
        }
      })

      const res = await app.inject({
        method: 'POST',
        url: '/keys/master',
        headers: authHeader(owner),
        payload: { currentPassword: TEST_PASSWORD, expectedMkVersion: 1, wrappers: [{ kind: 'password', ciphertext: 'bm92eWotcGFyb2w=' }], reset: true }
      })
      // Снести обёртки, не заменив ключ, — это потеря доступа, а не обновление.
      expect(res.statusCode).toBe(400)
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
        include: { keyWrappers: true }
      })
      expect(stored.keyWrappers).toHaveLength(1)
      expect(stored.mkEncPrivKey).toBe('c3RhcmFqYS1vYmVydGth')
    })
  })

  it('отдаёт владельцу отставные пары, чтобы он мог поднять старую переписку', async () => {
    const owner = await ownerWithKeys({ history: false })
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
