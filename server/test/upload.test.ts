import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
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

  it('файл в пределах лимита (10 МБ) загружается', async () => {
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

  it('файл больше 10 МБ отклоняется с 413', async () => {
    const data = Buffer.alloc(11 * 1024 * 1024, 1) // 11 МБ — выше лимита в 10 МБ (upload.ts)
    const { body, contentType } = buildMultipartFile('big.bin', data)
    const res = await app.inject({
      method: 'POST',
      url: '/upload',
      headers: { ...authHeader(user), 'content-type': contentType },
      payload: body
    })
    expect(res.statusCode).toBe(413)
  })
})
