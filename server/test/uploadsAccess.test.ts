import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

// Multipart-конверт вручную — как в upload.test.ts (пакет form-data не объявлен зависимостью)
function buildMultipartFile(filename: string, data: Buffer): { body: Buffer; contentType: string } {
  const boundary = '----vitest-boundary-' + Math.random().toString(16).slice(2)
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return { body: Buffer.concat([head, data, tail]), contentType: `multipart/form-data; boundary=${boundary}` }
}

async function upload(app: FastifyInstance, user: TestUser, filename = 'file.bin') {
  const { body, contentType } = buildMultipartFile(filename, Buffer.alloc(512, 7))
  const res = await app.inject({
    method: 'POST',
    url: '/upload',
    headers: { ...authHeader(user), 'content-type': contentType },
    payload: body
  })
  expect(res.statusCode).toBe(200)
  return res.json() as { url: string; name: string; type: string; size: number }
}

async function mediaTokenOf(app: FastifyInstance, user: TestUser): Promise<string> {
  const res = await app.inject({ method: 'GET', url: '/auth/media-token', headers: authHeader(user) })
  expect(res.statusCode).toBe(200)
  return (res.json() as { mediaToken: string }).mediaToken
}

function fileGet(app: FastifyInstance, cleanUrl: string, mediaToken?: string) {
  const url = mediaToken ? `${cleanUrl}?t=${encodeURIComponent(mediaToken)}` : cleanUrl
  return app.inject({ method: 'GET', url })
}

describe('приватная раздача /uploads/', () => {
  let app: FastifyInstance
  let sender: TestUser
  let recipient: TestUser
  let outsider: TestUser
  let senderMedia: string
  let recipientMedia: string
  let outsiderMedia: string
  let uploadedUrl: string // как вернул /upload — с подписью ?u=
  let cleanUrl: string // чистый /uploads/<имя> — так вложение хранится в БД

  beforeAll(async () => {
    app = await makeApp()
    sender = await registerUser(app)
    recipient = await registerUser(app)
    outsider = await registerUser(app)
    senderMedia = await mediaTokenOf(app, sender)
    recipientMedia = await mediaTokenOf(app, recipient)
    outsiderMedia = await mediaTokenOf(app, outsider)
    const up = await upload(app, sender)
    uploadedUrl = up.url
    cleanUrl = uploadedUrl.split('?')[0]
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('/upload возвращает url с подписью загрузки ?u=', () => {
    expect(uploadedUrl).toMatch(/^\/uploads\/[a-f0-9]{32}\.bin\?u=[A-Za-z0-9_-]+$/)
  })

  it('без медиа-токена файл не отдаётся (401)', async () => {
    expect((await fileGet(app, cleanUrl)).statusCode).toBe(401)
  })

  it('с подделанным медиа-токеном — 401', async () => {
    const forged = senderMedia.replace(/[^.]+$/, 'x'.repeat(43))
    expect((await fileGet(app, cleanUrl, forged)).statusCode).toBe(401)
  })

  it('свежезагруженный (ещё не прикреплённый) файл виден любому вошедшему', async () => {
    expect((await fileGet(app, cleanUrl, outsiderMedia)).statusCode).toBe(200)
  })

  it('вложение лички видно только участникам переписки', async () => {
    await prisma.directMessage.create({
      data: {
        senderId: sender.id,
        recipientId: recipient.id,
        content: 'сообщение с файлом',
        attachmentUrl: cleanUrl,
        attachmentName: 'file.bin',
        attachmentType: 'application/octet-stream',
        attachmentSize: 512
      }
    })
    expect((await fileGet(app, cleanUrl, senderMedia)).statusCode).toBe(200)
    expect((await fileGet(app, cleanUrl, recipientMedia)).statusCode).toBe(200)
    expect((await fileGet(app, cleanUrl, outsiderMedia)).statusCode).toBe(403)
  })

  it('чужой известный url нельзя «отмыть», прикрепив к своему посту (нет подписи)', async () => {
    const serverRes = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(outsider),
      payload: { name: 'Сервер постороннего' }
    })
    expect(serverRes.statusCode).toBe(201)
    const serverId = (serverRes.json() as { server: { id: string } }).server.id
    const discRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/discussions`,
      headers: authHeader(outsider),
      payload: { title: 'Тема', content: 'первый пост' }
    })
    expect(discRes.statusCode).toBe(200)
    const discId = (discRes.json() as { id: string }).id

    // Чужой чистый url без подписи — вложение молча отбрасывается
    const postRes = await app.inject({
      method: 'POST',
      url: `/discussions/${discId}/posts`,
      headers: authHeader(outsider),
      payload: {
        content: 'пытаюсь протащить чужой файл',
        attachment: { url: cleanUrl, name: 'file.bin', type: 'application/octet-stream', size: 512 }
      }
    })
    expect(postRes.statusCode).toBe(200)
    const laundered = await prisma.post.findFirst({ where: { discussionId: discId, attachmentUrl: cleanUrl } })
    expect(laundered).toBeNull()

    // А свой файл со своей подписью прикрепляется нормально
    const own = await upload(app, outsider, 'mine.bin')
    const okRes = await app.inject({
      method: 'POST',
      url: `/discussions/${discId}/posts`,
      headers: authHeader(outsider),
      payload: { content: 'свой файл', attachment: { url: own.url, name: own.name, type: own.type, size: own.size } }
    })
    expect(okRes.statusCode).toBe(200)
    const attached = await prisma.post.findFirst({
      where: { discussionId: discId, attachmentUrl: own.url.split('?')[0] }
    })
    expect(attached).not.toBeNull()
  })

  it('аватарка ставится только со своей подписью и видна всем вошедшим', async () => {
    // Чужой файл (без подписи и с чужой подписью) аватаркой не ставится
    const stealClean = await app.inject({
      method: 'POST',
      url: '/auth/avatar',
      headers: authHeader(outsider),
      payload: { url: cleanUrl }
    })
    expect(stealClean.statusCode).toBe(400)
    const stealSigned = await app.inject({
      method: 'POST',
      url: '/auth/avatar',
      headers: authHeader(outsider),
      payload: { url: uploadedUrl } // подпись sender'а, но ставит outsider
    })
    expect(stealSigned.statusCode).toBe(400)

    // Свой свежий файл — ставится, и файл становится виден любому вошедшему
    const avatar = await upload(app, sender, 'ava.png')
    const setRes = await app.inject({
      method: 'POST',
      url: '/auth/avatar',
      headers: authHeader(sender),
      payload: { url: avatar.url }
    })
    expect(setRes.statusCode).toBe(200)
    const avatarClean = avatar.url.split('?')[0]
    expect((setRes.json() as { user: { avatarUrl: string } }).user.avatarUrl).toBe(avatarClean)
    expect((await fileGet(app, avatarClean, outsiderMedia)).statusCode).toBe(200)
  })

  it('завершение одной сессии немедленно отзывает её медиа-токен', async () => {
    const session = await prisma.session.findFirstOrThrow({ where: { userId: recipient.id } })
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/auth/sessions/${session.id}`,
      headers: authHeader(recipient)
    })
    expect(revoked.statusCode).toBe(200)
    expect((await fileGet(app, cleanUrl, recipientMedia)).statusCode).toBe(401)
  })

  it('смена пароля отзывает старый медиа-токен', async () => {
    const NEW_PASSWORD = 'New-password-456!'
    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: authHeader(outsider),
      payload: { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }
    })
    expect(res.statusCode).toBe(200)
    // Файл, который раньше отдавался по этому токену, теперь 401
    expect((await fileGet(app, cleanUrl, outsiderMedia)).statusCode).toBe(401)
  })
})
