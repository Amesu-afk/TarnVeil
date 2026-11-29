import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

// Уживленная сессия не должна давать права на ключевой материал без пароля.
// Здесь также закрыты атомарные claims первичной инициализации и согласованность
// прямой recovery-обёртки с обёрткой Master Key.
describe('защита ключей E2EE от уживленной сессии', () => {
  let app: FastifyInstance
  let owner: TestUser

  const b64 = (value: string) => Buffer.from(value).toString('base64')
  const OLD_PUB = b64('old-public')
  const OLD_PRIV = b64('old-private')
  const NEW_PUB = b64('new-public')
  const NEW_PRIV = b64('new-private')
  const OTHER_PUB = b64('other-public')
  const OTHER_PRIV = b64('other-private')
  const OLD_RECOVERY = b64('old-recovery-wrapper')
  const NEW_RECOVERY = b64('new-recovery-wrapper')
  const OLD_MASTER_WRAPPER = b64('old-master-recovery-wrapper')
  const NEW_MASTER_WRAPPER = b64('new-master-recovery-wrapper')
  const PASSWORD_WRAPPER = b64('password-wrapper')
  const SECRET_PUB = b64('secret-public-key')
  const SECRET_PRIV = b64('secret-encrypted-private-key')
  const SECRET_BACKUP = { salt: b64('salt'), iv: b64('123456789012'), ciphertext: b64('backup'), verifier: b64('verifier') }
  const VERIFIER = Buffer.alloc(32).toString('base64')
  const WRONG_PASSWORD = 'Wrong-password-123!'

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  beforeEach(async () => {
    await prisma.masterKeyWrapper.deleteMany({ where: { userId: owner.id } })
    await prisma.secretKeyBackup.deleteMany({ where: { userId: owner.id } })
    await prisma.user.update({
      where: { id: owner.id },
      data: {
        mustChangePassword: false,
        pubKey: OLD_PUB,
        encPrivKey: OLD_PRIV,
        secretPubKey: null,
        secretEncPrivKey: null,
        secretKeyVersion: 0,
        mkEncPrivKey: b64('old-master-key'),
        mkVersion: 1,
        escrowEncPrivKey: b64('escrow-wrapper'),
        recoveryEncPrivKey: OLD_RECOVERY,
        recoveryCodeHash: 'old-own-code-hash',
        adminRecoveryEncPrivKey: b64('admin-wrapper'),
        adminRecoveryCodeSealed: b64('sealed-admin-code'),
        adminRecoveryCodeHash: 'old-admin-code-hash',
        keyWrappers: {
          create: [
            { kind: 'password', ciphertext: PASSWORD_WRAPPER },
            { kind: 'recovery_code', ciphertext: OLD_MASTER_WRAPPER, sealedSecret: b64('stale-secret') }
          ]
        }
      }
    })
  })

  async function storedState() {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: owner.id },
      include: { keyWrappers: { orderBy: { kind: 'asc' } } }
    })
    return {
      pubKey: user.pubKey,
      encPrivKey: user.encPrivKey,
      mkEncPrivKey: user.mkEncPrivKey,
      mkVersion: user.mkVersion,
      escrowEncPrivKey: user.escrowEncPrivKey,
      recoveryEncPrivKey: user.recoveryEncPrivKey,
      recoveryCodeHash: user.recoveryCodeHash,
      adminRecoveryEncPrivKey: user.adminRecoveryEncPrivKey,
      adminRecoveryCodeSealed: user.adminRecoveryCodeSealed,
      adminRecoveryCodeHash: user.adminRecoveryCodeHash,
      wrappers: user.keyWrappers.map(({ kind, ciphertext, sealedSecret }) => ({ kind, ciphertext, sealedSecret }))
    }
  }

  it('не меняет backups без пароля или с неверным паролем', async () => {
    const before = await storedState()
    for (const currentPassword of [undefined, WRONG_PASSWORD]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/backups',
        headers: authHeader(owner),
        payload: {
          currentPassword,
          recoveryEncPrivKey: NEW_RECOVERY,
          recoveryVerifier: VERIFIER,
          recoveryMasterWrapper: NEW_MASTER_WRAPPER,
          escrowEncPrivKey: b64('stolen-escrow')
        }
      })
      expect(res.statusCode).toBe(400)
      expect(await storedState()).toEqual(before)
    }
  })

  it('не создаёт secret key без пароля или с неверным паролем', async () => {
    for (const currentPassword of [undefined, WRONG_PASSWORD]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/secret',
        headers: authHeader(owner),
        payload: {
          currentPassword,
          pubKey: SECRET_PUB,
          encPrivKey: SECRET_PRIV,
          backup: SECRET_BACKUP
        }
      })
      expect(res.statusCode).toBe(400)
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
        select: { secretPubKey: true, secretEncPrivKey: true, secretKeyVersion: true }
      })
      expect(stored).toEqual({ secretPubKey: null, secretEncPrivKey: null, secretKeyVersion: 0 })
      expect(await prisma.secretKeyBackup.count({ where: { userId: owner.id } })).toBe(0)
    }
  })

  it('перевыпуск recovery-кода атомарно заменяет обёртку Master Key', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        recoveryEncPrivKey: NEW_RECOVERY,
        recoveryVerifier: VERIFIER,
        recoveryMasterWrapper: NEW_MASTER_WRAPPER
      }
    })
    expect(res.statusCode).toBe(200)

    const stored = await storedState()
    expect(stored.recoveryEncPrivKey).toBe(NEW_RECOVERY)
    expect(stored.recoveryCodeHash).not.toBe('old-own-code-hash')
    expect(stored.wrappers).toEqual([
      { kind: 'password', ciphertext: PASSWORD_WRAPPER, sealedSecret: null },
      { kind: 'recovery_code', ciphertext: NEW_MASTER_WRAPPER, sealedSecret: null }
    ])
  })

  it('удаляет старую recovery_code обёртку Master Key при смене прямой обёртки без новой', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: authHeader(owner),
      payload: { currentPassword: TEST_PASSWORD, recoveryEncPrivKey: NEW_RECOVERY }
    })
    expect(res.statusCode).toBe(200)

    const stored = await storedState()
    expect(stored.recoveryEncPrivKey).toBe(NEW_RECOVERY)
    expect(stored.recoveryCodeHash).toBeNull()
    expect(stored.wrappers).toEqual([{ kind: 'password', ciphertext: PASSWORD_WRAPPER, sealedSecret: null }])
  })

  it('отклоняет некорректную recoveryMasterWrapper до любых изменений', async () => {
    const before = await storedState()
    const res = await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        recoveryEncPrivKey: NEW_RECOVERY,
        recoveryMasterWrapper: 'not-base64!'
      }
    })
    expect(res.statusCode).toBe(400)
    expect(await storedState()).toEqual(before)
  })

  it('не меняет Master Key без пароля или с неверным паролем', async () => {
    const before = await storedState()
    for (const currentPassword of [undefined, WRONG_PASSWORD]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/master',
        headers: authHeader(owner),
        payload: {
          currentPassword,
          expectedMkVersion: 1,
          mkEncPrivKey: b64('stolen-master-key'),
          wrappers: [{ kind: 'password', ciphertext: b64('stolen-password-wrapper') }],
          reset: true
        }
      })
      expect(res.statusCode).toBe(400)
      expect(await storedState()).toEqual(before)
    }
  })

  it('отклоняет отсутствующую или некорректную expectedMkVersion без изменений', async () => {
    const before = await storedState()
    for (const expectedMkVersion of [undefined, -1, 1.5, '1', 2_147_483_648]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/master',
        headers: authHeader(owner),
        payload: {
          currentPassword: TEST_PASSWORD,
          expectedMkVersion,
          wrappers: [{ kind: 'password', ciphertext: b64('invalid-version-wrapper') }]
        }
      })
      expect(res.statusCode).toBe(400)
      expect(await storedState()).toEqual(before)
    }
  })

  it('при гонке Master Key применяет только один snapshot и не оставляет обёртки проигравшего', async () => {
    const before = await storedState()
    const candidates = [
      { mkEncPrivKey: b64('race-master-a'), wrapper: b64('race-password-a') },
      { mkEncPrivKey: b64('race-master-b'), wrapper: b64('race-password-b') }
    ]
    const results = await Promise.all(
      candidates.map((candidate) =>
        app.inject({
          method: 'POST',
          url: '/keys/master',
          headers: authHeader(owner),
          payload: {
            currentPassword: TEST_PASSWORD,
            expectedMkVersion: before.mkVersion,
            mkEncPrivKey: candidate.mkEncPrivKey,
            wrappers: [{ kind: 'password', ciphertext: candidate.wrapper }],
            reset: true
          }
        })
      )
    )
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409])
    const conflict = results.find((res) => res.statusCode === 409)!
    expect(conflict.json()).toMatchObject({ code: 'master_version_conflict' })
    const winner = candidates[results.findIndex((res) => res.statusCode === 200)]

    const stored = await storedState()
    expect(stored).toMatchObject({
      pubKey: before.pubKey,
      encPrivKey: before.encPrivKey,
      mkEncPrivKey: winner.mkEncPrivKey,
      mkVersion: before.mkVersion + 1,
      wrappers: [{ kind: 'password', ciphertext: winner.wrapper, sealedSecret: null }]
    })
  })

  it('не перешифровывает приватный ключ без пароля или с неверным паролем', async () => {
    const before = await storedState()
    for (const currentPassword of [undefined, WRONG_PASSWORD]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/rewrap',
        headers: authHeader(owner),
        payload: { currentPassword, encPrivKey: NEW_PRIV }
      })
      expect(res.statusCode).toBe(400)
      expect(await storedState()).toEqual(before)
    }
  })

  it('принимает перешифровку приватного ключа с верным паролем', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/keys/rewrap',
      headers: authHeader(owner),
      payload: { currentPassword: TEST_PASSWORD, encPrivKey: NEW_PRIV }
    })
    expect(res.statusCode).toBe(200)
    expect(await storedState()).toMatchObject({ pubKey: OLD_PUB, encPrivKey: NEW_PRIV })
  })

  it('не создаёт пару ключей без пароля или с неверным паролем', async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { pubKey: null, encPrivKey: null } })
    for (const currentPassword of [undefined, WRONG_PASSWORD]) {
      const res = await app.inject({
        method: 'POST',
        url: '/keys/init',
        headers: authHeader(owner),
        payload: { currentPassword, pubKey: NEW_PUB, encPrivKey: NEW_PRIV }
      })
      expect(res.statusCode).toBe(400)
      expect((await storedState()).pubKey).toBeNull()
    }
  })

  it('повторный init возвращает сохранённую пару и не перезаписывает её', async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { pubKey: null, encPrivKey: null } })
    const first = await app.inject({
      method: 'POST',
      url: '/keys/init',
      headers: authHeader(owner),
      payload: { currentPassword: TEST_PASSWORD, pubKey: NEW_PUB, encPrivKey: NEW_PRIV }
    })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ pubKey: NEW_PUB, encPrivKey: NEW_PRIV, created: true })

    const second = await app.inject({
      method: 'POST',
      url: '/keys/init',
      headers: authHeader(owner),
      payload: { currentPassword: TEST_PASSWORD, pubKey: OTHER_PUB, encPrivKey: OTHER_PRIV }
    })
    expect(second.statusCode).toBe(200)
    expect(second.json()).toMatchObject({ pubKey: NEW_PUB, encPrivKey: NEW_PRIV, created: false })
    expect(await storedState()).toMatchObject({ pubKey: NEW_PUB, encPrivKey: NEW_PRIV })
  })

  it('при гонке init создаёт ровно одну пару', async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { pubKey: null, encPrivKey: null } })
    const candidates = [
      { pubKey: NEW_PUB, encPrivKey: NEW_PRIV },
      { pubKey: OTHER_PUB, encPrivKey: OTHER_PRIV }
    ]
    const results = await Promise.all(
      candidates.map((keys) =>
        app.inject({
          method: 'POST',
          url: '/keys/init',
          headers: authHeader(owner),
          payload: { currentPassword: TEST_PASSWORD, ...keys }
        })
      )
    )
    expect(results.map((res) => res.statusCode)).toEqual([200, 200])
    expect(results.map((res) => (res.json() as { created: boolean }).created).sort()).toEqual([false, true])
    const winner = candidates[results.findIndex((res) => (res.json() as { created: boolean }).created)]
    expect(await storedState()).toMatchObject(winner)
  })

  it('init с временным паролем остаётся доступным для завершения восстановления', async () => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { pubKey: null, encPrivKey: null, mustChangePassword: true }
    })
    const res = await app.inject({
      method: 'POST',
      url: '/keys/init',
      headers: authHeader(owner),
      payload: { currentPassword: TEST_PASSWORD, pubKey: NEW_PUB, encPrivKey: NEW_PRIV }
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ created: true })
  })
})
