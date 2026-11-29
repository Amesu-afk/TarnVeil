import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { pbkdf2Sync } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  authHeader,
  closeApp,
  makeApp,
  prisma,
  promoteToGlobalAdmin,
  TEST_PASSWORD,
  uniqueUsername,
  type TestUser
} from './helpers'

// Возврат доступа по коду восстановления — единственный путь назад для забывшего пароль:
// ни почты, ни телефона у аккаунта нет. До этого роута оставался только ручной сброс
// администратором, а найти его человеку было негде.
//
// Отпечаток кода считает клиент (deriveRecoveryVerifier в client/src/lib/crypto/e2ee.ts).
// Повторяем ту же схему здесь: разойдясь параметрами, тесты проверяли бы не тот код,
// который реально ходит по сети.
const VERIFIER_SALT = 'tarnveil-recovery-verifier-v1'
const VERIFIER_ITERS = 200_000

function verifierFor(code: string): string {
  return pbkdf2Sync(code, VERIFIER_SALT, VERIFIER_ITERS, 32, 'sha256').toString('base64')
}

const CODE = 'abcde-fghij-kmnpq-rstuv-wxyz2'
const NEW_PASSWORD = 'Recovered-password-456!'

// Лимит на /auth/recover жёсткий (5 за 15 минут) и ключуется по IP клиента. В inject
// все запросы приходят с одного адреса, поэтому тесты быстро съедали бюджет друг друга
// и падали с 429. Выдаём каждому запросу свой адрес через X-Forwarded-For — сервер
// доверяет ему за прокси (trustProxy в app.ts). Заодно это и проверка, что лимит
// именно per-IP, а не общий.
let ipCounter = 0
function freshIp(): Record<string, string> {
  ipCounter += 1
  return { 'x-forwarded-for': `10.${Math.floor(ipCounter / 60000) % 250}.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}` }
}

describe('возврат доступа по коду восстановления', () => {
  let app: FastifyInstance

  // Общий registerUser рассчитан на несколько регистраций на файл: у /auth/register свой
  // лимит по IP. Здесь пользователей нужно больше десятка, поэтому регистрируем сами и
  // тем же приёмом разводим по адресам. Трогать общий хелпер незачем — он про другое.
  async function newUser(): Promise<TestUser> {
    const username = uniqueUsername('rec')
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      headers: freshIp(),
      payload: { username, password: TEST_PASSWORD }
    })
    if (res.statusCode !== 201) throw new Error(`регистрация ${username} вернула ${res.statusCode}: ${res.body}`)
    const body = res.json() as { token: string; user: { id: string } }
    return { id: body.user.id, username, token: body.token }
  }

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  // Клиент кладёт отпечаток вместе с обёрткой ключа через /keys/backups. Обёртка здесь
  // фиктивная: сервер её не открывает, ему важен только отпечаток.
  async function giveRecoveryCode(user: { token: string }, code = CODE) {
    const res = await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        currentPassword: TEST_PASSWORD,
        recoveryEncPrivKey: 'ZmFrZS13cmFwcGVy',
        recoveryVerifier: verifierFor(code)
      }
    })
    expect(res.statusCode).toBe(200)
  }

  it('меняет пароль по верному коду и пускает в аккаунт', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)

    const res = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { token: string }).token).toBeTruthy()

    // Новый пароль работает, старый — нет.
    const withNew = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: freshIp(),
      payload: { username: user.username, password: NEW_PASSWORD }
    })
    expect(withNew.statusCode).toBe(200)
    const withOld = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: freshIp(),
      payload: { username: user.username, password: TEST_PASSWORD }
    })
    expect(withOld.statusCode).toBe(401)
  })

  it('использованный код восстановления одноразовый', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)

    const first = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(first.statusCode).toBe(200)

    const repeated = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: 'Another-recovery-99!' }
    })
    expect(repeated.statusCode).toBe(401)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).recoveryCodeHash).toBeNull()

    // Второй запрос не переписывает пароль, установленный первым.
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: freshIp(),
      payload: { username: user.username, password: NEW_PASSWORD }
    })
    expect(login.statusCode).toBe(200)
  })

  it('при гонке один recovery code принимается только один раз', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)

    const [first, second] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
      }),
      app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: 'Concurrent-recovery-99!' }
      })
    ])
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 401])
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).recoveryCodeHash).toBeNull()
  })

  it('возвращает mediaRevocationPending, если control plane не отозвал медиа', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)
    const previousFetch = globalThis.fetch
    const previousSecret = process.env.TARNMEDIA_CONTROL_SECRET
    const previousUrl = process.env.TARNMEDIA_CONTROL_URL
    process.env.TARNMEDIA_CONTROL_SECRET = 'recover-test-control-secret-at-least-32-chars'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:1'
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('control plane unavailable'))
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ mediaRevocationPending: true })
    } finally {
      globalThis.fetch = previousFetch
      if (previousSecret === undefined) delete process.env.TARNMEDIA_CONTROL_SECRET
      else process.env.TARNMEDIA_CONTROL_SECRET = previousSecret
      if (previousUrl === undefined) delete process.env.TARNMEDIA_CONTROL_URL
      else process.env.TARNMEDIA_CONTROL_URL = previousUrl
    }
  })

  it('НЕ трогает ключ переписки: история должна остаться читаемой', async () => {
    const user = await newUser()
    await app.inject({
      method: 'POST',
      url: '/keys/init',
      headers: authHeader(user),
      payload: { currentPassword: TEST_PASSWORD, pubKey: 'cHVibGljLWtleQ==', encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' }
    })
    await giveRecoveryCode(user)

    await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })

    const after = await prisma.user.findUnique({ where: { id: user.id }, select: { pubKey: true } })
    expect(after?.pubKey).toBe('cHVibGljLWtleQ==')
  })

  it('рвёт все прежние сессии и пишет след в журнал безопасности', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)
    const before = await prisma.user.findUnique({
      where: { id: user.id },
      select: { sessionVersion: true }
    })

    await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })

    const after = await prisma.user.findUnique({
      where: { id: user.id },
      select: { sessionVersion: true }
    })
    expect(after!.sessionVersion).toBe(before!.sessionVersion + 1)

    // Токен, выданный до восстановления, больше ничего не подтверждает.
    const stale = await app.inject({ method: 'GET', url: '/auth/me', headers: authHeader(user) })
    expect(stale.statusCode).toBe(401)

    const alerts = await prisma.securityAlert.count({
      where: { userId: user.id, kind: 'password_recovered' }
    })
    expect(alerts).toBe(1)
  })

  it('чужой код не подходит', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)

    const res = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: {
        username: user.username,
        recoveryVerifier: verifierFor('zzzzz-zzzzz-zzzzz-zzzzz-zzzzz'),
        newPassword: NEW_PASSWORD
      }
    })
    expect(res.statusCode).toBe(401)
    // Пароль остался прежним — неудачная попытка ничего не меняет.
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: freshIp(),
      payload: { username: user.username, password: TEST_PASSWORD }
    })
    expect(login.statusCode).toBe(200)
  })

  it('аккаунту без кода отвечает тем же отказом, что и при неверном коде', async () => {
    // Ответы обязаны совпадать дословно: иначе форма превращается в способ узнать,
    // у кого код заведён, а у кого нет.
    const user = await newUser()
    const res = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(res.statusCode).toBe(401)

    const unknown = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: 'no-such-user-at-all', recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(unknown.statusCode).toBe(401)
    expect(unknown.json()).toEqual(res.json())
  })

  it('не принимает слабый новый пароль', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)
    const res = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: '123' }
    })
    expect(res.statusCode).toBe(400)
  })

  it('смена кода обесценивает прежний', async () => {
    const user = await newUser()
    await giveRecoveryCode(user)
    const NEXT = 'zzzzz-yyyyy-xxxxx-wwwww-vvvvv'
    await giveRecoveryCode(user, NEXT)

    const withOld = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(withOld.statusCode).toBe(401)

    const withNew = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(NEXT), newPassword: NEW_PASSWORD }
    })
    expect(withNew.statusCode).toBe(200)
  })

  it('обёртка без отпечатка снимает прежний отпечаток, а не оставляет его висеть', async () => {
    // Клиент прежней версии умеет слать только обёртку. Оставить при этом старый
    // отпечаток нельзя: он пускал бы в аккаунт кодом, которым уже не расшифровать
    // переписку.
    const user = await newUser()
    await giveRecoveryCode(user)
    await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: authHeader(user),
      payload: { currentPassword: TEST_PASSWORD, recoveryEncPrivKey: 'bmV3LXdyYXBwZXI=' }
    })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/recover',
      headers: freshIp(),
      payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
    })
    expect(res.statusCode).toBe(401)
  })

  // Код, выданный администратором из эскроу-копии, для владельца аккаунта — такая же
  // бумажка, как собственный. Заставлять его помнить, откуда код взялся, значит упереть
  // человека в отказ на ровном месте.
  describe('код, выданный администратором', () => {
    const ADMIN_CODE = 'qqqqq-wwwww-eeeee-rrrrr-ttttt'

    async function issueAdminCode(userId: string, admin: { token: string }, retiredKeyId?: string) {
      return app.inject({
        method: 'POST',
        url: `/admin/users/${userId}/issue-recovery`,
        headers: { authorization: `Bearer ${admin.token}` },
        payload: {
          recoveryEncPrivKey: 'YWRtaW4td3JhcHBlcg==',
          adminRecoveryCodeSealed: 'c2VhbGVkLWNvZGU=',
          recoveryVerifier: verifierFor(ADMIN_CODE),
          ...(retiredKeyId ? { retiredKeyId } : {})
        }
      })
    }

    it('пускает в аккаунт так же, как собственный', async () => {
      const admin = await newUser()
      await promoteToGlobalAdmin(admin)
      const user = await newUser()
      await app.inject({
        method: 'POST',
        url: '/keys/init',
        headers: authHeader(user),
        payload: { currentPassword: TEST_PASSWORD, pubKey: 'cHVibGljLWtleQ==', encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' }
      })
      expect((await issueAdminCode(user.id, admin)).statusCode).toBe(200)

      const res = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(ADMIN_CODE), newPassword: NEW_PASSWORD }
      })
      expect(res.statusCode).toBe(200)
    })

    it('собственный код не отменяет независимый admin-код', async () => {
      const admin = await newUser()
      await promoteToGlobalAdmin(admin)
      const user = await newUser()
      await app.inject({
        method: 'POST',
        url: '/keys/init',
        headers: authHeader(user),
        payload: { currentPassword: TEST_PASSWORD, pubKey: 'cHVibGljLWtleQ==', encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' }
      })
      await giveRecoveryCode(user)
      await issueAdminCode(user.id, admin)

      const own = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
      })
      expect(own.statusCode).toBe(200)

      const ownAgain = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
      })
      expect(ownAgain.statusCode).toBe(401)
      const afterOwn = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
      expect(afterOwn.recoveryCodeHash).toBeNull()
      expect(afterOwn.adminRecoveryCodeHash).not.toBeNull()

      const fromAdmin = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(ADMIN_CODE), newPassword: NEW_PASSWORD }
      })
      expect(fromAdmin.statusCode).toBe(200)
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).adminRecoveryCodeHash).toBeNull()
    })

    it('одноразовый admin-код не отменяет собственный код пользователя', async () => {
      const admin = await newUser()
      await promoteToGlobalAdmin(admin)
      const user = await newUser()
      await app.inject({
        method: 'POST',
        url: '/keys/init',
        headers: authHeader(user),
        payload: { currentPassword: TEST_PASSWORD, pubKey: 'cHVibGljLWtleQ==', encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' }
      })
      await giveRecoveryCode(user)
      await issueAdminCode(user.id, admin)

      const fromAdmin = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(ADMIN_CODE), newPassword: NEW_PASSWORD }
      })
      expect(fromAdmin.statusCode).toBe(200)

      const adminAgain = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(ADMIN_CODE), newPassword: NEW_PASSWORD }
      })
      expect(adminAgain.statusCode).toBe(401)
      const afterAdmin = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
      expect(afterAdmin.adminRecoveryCodeHash).toBeNull()
      expect(afterAdmin.recoveryCodeHash).not.toBeNull()

      const own = await app.inject({
        method: 'POST',
        url: '/auth/recover',
        headers: freshIp(),
        payload: { username: user.username, recoveryVerifier: verifierFor(CODE), newPassword: NEW_PASSWORD }
      })
      expect(own.statusCode).toBe(200)
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).recoveryCodeHash).toBeNull()
    })
  })

  it('отпечаток без обёртки не принимается', async () => {
    const user = await newUser()
    const res = await app.inject({
      method: 'POST',
      url: '/keys/backups',
      headers: authHeader(user),
      payload: { currentPassword: TEST_PASSWORD, recoveryVerifier: verifierFor(CODE) }
    })
    expect(res.statusCode).toBe(400)
  })
})
