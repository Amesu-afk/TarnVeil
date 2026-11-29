import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readdir } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import {
  UPLOAD_DIR,
  UPLOAD_QUOTA_BYTES,
  UPLOAD_QUOTA_WINDOW_MS,
  uploadQuota
} from '../src/routes/upload'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

// Собираем multipart/form-data вручную (форматом это простой текстовый конверт вокруг байтов) —
// пакет form-data в проекте есть только транзитивно, объявлять его отдельной зависимостью
// ради одного теста не стали.
function buildMultipartFile(
  filename: string,
  data: Buffer
): { body: Buffer; contentType: string } {
  const boundary = '----vitest-boundary-' + Math.random().toString(16).slice(2)
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return { body: Buffer.concat([head, data, tail]), contentType: `multipart/form-data; boundary=${boundary}` }
}

describe('загрузка вложений', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('файл в пределах лимита (50 МБ) загружается', async () => {
    const data = Buffer.alloc(1024, 1) // 1 КБ — заведомо ниже лимита
    const { body, contentType } = buildMultipartFile('small.bin', data)
    const res = await app.inject({
      method: 'POST',
      url: '/upload',
      headers: { ...authHeader(user), 'content-type': contentType },
      payload: body
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { url: string }).url).toMatch(/^\/uploads\//)
  })

  it('файл больше 50 МБ отклоняется с 413', async () => {
    const data = Buffer.alloc(51 * 1024 * 1024, 1) // 51 МБ — выше лимита в 50 МБ (upload.ts)
    const { body, contentType } = buildMultipartFile('big.bin', data)
    const res = await app.inject({
      method: 'POST',
      url: '/upload',
      headers: { ...authHeader(user), 'content-type': contentType },
      payload: body
    })
    expect(res.statusCode).toBe(413)
  })

  it('при исчерпанной byte quota возвращает 429 и удаляет частичный файл', async () => {
    const quotaUser = await registerUser(app)
    const held = uploadQuota.reserve(quotaUser.id, UPLOAD_QUOTA_BYTES)
    expect(held.ok).toBe(true)
    if (!held.ok) return

    try {
      const before = (await readdir(UPLOAD_DIR)).sort()
      const { body, contentType } = buildMultipartFile('over-quota.bin', Buffer.alloc(4096, 3))
      const res = await app.inject({
        method: 'POST',
        url: '/upload',
        headers: { ...authHeader(quotaUser), 'content-type': contentType },
        payload: body
      })

      expect(res.statusCode).toBe(429)
      expect(res.json()).toMatchObject({ code: 'upload_quota_exceeded' })
      expect(res.headers['retry-after']).toBe(String(Math.ceil(UPLOAD_QUOTA_WINDOW_MS / 1000)))
      expect((await readdir(UPLOAD_DIR)).sort()).toEqual(before)
    } finally {
      held.release()
    }

    expect(uploadQuota.usage(quotaUser.id).usedBytes).toBe(0)
  })
})
