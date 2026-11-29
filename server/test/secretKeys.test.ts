import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

// Секретные чаты: сервер хранит отдельную пару ключей и бэкап Secret Master Key,
// но не получает ни сам SMK, ни код восстановления. Escrow-полей у секретных
// ключей быть не должно — иначе «секретный» чат читался бы владельцем escrow-ключа.
describe('ключи секретных чатов', () => {
  let app: FastifyInstance
  let owner: TestUser
  let peer: TestUser
  let racer: TestUser

  const b64 = (value: string) => Buffer.from(value).toString('base64')
  const PUB = b64('secret-public-key')
  const ENC_PRIV = b64('secret-encrypted-private-key')

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    peer = await registerUser(app)
    racer = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  function create(backup: Record<string, string> = { salt: b64('salt'), iv: b64('123456789012'), ciphertext: b64('backup'), verifier: b64('verifier') }) {
    return app.inject({
      method: 'POST',
      url: '/keys/secret',
      headers: authHeader(owner),
      payload: { pubKey: PUB, encPrivKey: ENC_PRIV, backup, currentPassword: TEST_PASSWORD }
    })
  }

  it('создаёт ключ и бэкап, не принимает escrow-поля', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/keys/secret',
      headers: authHeader(owner),
      payload: {
        currentPassword: TEST_PASSWORD,
        pubKey: PUB,
        encPrivKey: ENC_PRIV,
        backup: { salt: b64('s'), iv: b64('i'), ciphertext: b64('c'), verifier: b64('v'), escrow: b64('x') }
      }
    })
    expect(bad.statusCode).toBe(400)

    const created = await create()
    expect(created.statusCode).toBe(200)
    expect(created.json()).toMatchObject({ ok: true, keyVersion: 1 })

    const own = await app.inject({ method: 'GET', url: '/keys/secret', headers: authHeader(owner) })
    expect(own.statusCode).toBe(200)
    expect(own.json()).toMatchObject({
      pubKey: PUB,
      encPrivKey: ENC_PRIV,
      keyVersion: 1,
      backup: { salt: b64('salt'), iv: b64('123456789012'), ciphertext: b64('backup') }
    })

    const again = await create()
    expect(again.statusCode).toBe(409)
    expect(again.json()).toMatchObject({ code: 'secret_key_exists' })
  })

  it('при гонке принимает только одну пару и не даёт проигравшему заменить бэкап', async () => {
    const candidates = [
      {
        pubKey: b64('race-public-a'),
        encPrivKey: b64('race-private-a'),
        backup: { salt: b64('salt-a'), iv: b64('123456789012'), ciphertext: b64('backup-a'), verifier: b64('verifier-a') }
      },
      {
        pubKey: b64('race-public-b'),
        encPrivKey: b64('race-private-b'),
        backup: { salt: b64('salt-b'), iv: b64('123456789012'), ciphertext: b64('backup-b'), verifier: b64('verifier-b') }
      }
    ]
    const results = await Promise.all(
      candidates.map((payload) =>
        app.inject({ method: 'POST', url: '/keys/secret', headers: authHeader(racer), payload: { ...payload, currentPassword: TEST_PASSWORD } })
      )
    )
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409])
    const loser = results.findIndex((res) => res.statusCode === 409)
    expect(results[loser].json()).toMatchObject({ code: 'secret_key_exists' })
    const winner = candidates[1 - loser]

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: racer.id },
      select: {
        secretPubKey: true,
        secretEncPrivKey: true,
        secretKeyVersion: true,
        secretKeyBackup: { select: { salt: true, iv: true, ciphertext: true, verifier: true } }
      }
    })
    expect(stored).toMatchObject({
      secretPubKey: winner.pubKey,
      secretEncPrivKey: winner.encPrivKey,
      secretKeyVersion: 1,
      secretKeyBackup: winner.backup
    })
  })

  it('отдаёт собеседнику только открытый ключ, без приватного и бэкапа', async () => {
    const res = await app.inject({ method: 'GET', url: `/keys/${owner.id}`, headers: authHeader(peer) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Record<string, unknown>
    expect(body.secretPubKey).toBe(PUB)
    expect(body).not.toHaveProperty('secretEncPrivKey')
    expect(body).not.toHaveProperty('backup')
    expect(body).not.toHaveProperty('secretKeyBackup')
  })

  it('обновляет только бэкап, не меняя пару ключей', async () => {
    const updated = await app.inject({
      method: 'PUT',
      url: '/keys/secret/backup',
      headers: authHeader(owner),
      payload: { salt: b64('salt2'), iv: b64('123456789012'), ciphertext: b64('backup2'), verifier: b64('verifier') }
    })
    expect(updated.statusCode).toBe(200)
    const own = await app.inject({ method: 'GET', url: '/keys/secret', headers: authHeader(owner) })
    expect(own.json()).toMatchObject({
      pubKey: PUB,
      encPrivKey: ENC_PRIV,
      backup: { salt: b64('salt2'), ciphertext: b64('backup2') }
    })
  })

  it('отклоняет перевыпуск бэкапа с чужим verifier', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/keys/secret/backup',
      headers: authHeader(owner),
      payload: { salt: b64('salt3'), iv: b64('123456789012'), ciphertext: b64('backup3'), verifier: b64('other') }
    })
    expect(res.statusCode).toBe(403)
  })

  it('не принимает бэкап до создания ключа и требует авторизацию', async () => {
    const before = await app.inject({
      method: 'PUT',
      url: '/keys/secret/backup',
      headers: authHeader(peer),
      payload: { salt: b64('s'), iv: b64('i'), ciphertext: b64('c'), verifier: b64('v') }
    })
    expect(before.statusCode).toBe(400)

    const anonymous = await app.inject({ method: 'GET', url: '/keys/secret' })
    expect(anonymous.statusCode).toBe(401)
  })
})
