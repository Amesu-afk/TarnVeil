import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  message: vi.fn(),
  directMessage: vi.fn(),
  groupDmMessage: vi.fn(),
  post: vi.fn(),
  user: vi.fn(),
  server: vi.fn(),
  groupDm: vi.fn()
}))

vi.mock('./prisma', () => ({
  prisma: {
    message: { findMany: mocks.message },
    directMessage: { findMany: mocks.directMessage },
    groupDmMessage: { findMany: mocks.groupDmMessage },
    post: { findMany: mocks.post },
    user: { findMany: mocks.user },
    server: { findMany: mocks.server },
    groupDm: { findMany: mocks.groupDm }
  }
}))

import { sweepOnce } from './uploadCleanup'

let dir: string

beforeEach(async () => {
  for (const mock of Object.values(mocks)) mock.mockReset().mockResolvedValue([])
  dir = await mkdtemp(join(tmpdir(), 'tarnveil-uploads-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// Файл старше суток: уборщик такие только и рассматривает.
async function oldFile(name: string): Promise<string> {
  const full = join(dir, name)
  await writeFile(full, 'x')
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
  await utimes(full, old, old)
  return full
}

describe('уборка uploads', () => {
  it('удаляет старый файл без ссылок', async () => {
    await oldFile('orphan.bin')
    await sweepOnce(dir)
    expect(await readdir(dir)).toEqual([])
  })

  it('не трогает свежий файл', async () => {
    await writeFile(join(dir, 'fresh.bin'), 'x')
    await sweepOnce(dir)
    expect(await readdir(dir)).toEqual(['fresh.bin'])
  })

  it('сохраняет файл, на который ссылается вложение', async () => {
    await oldFile('kept.bin')
    mocks.directMessage.mockResolvedValue([{ attachmentUrl: '/uploads/kept.bin' }])
    await sweepOnce(dir)
    expect(await readdir(dir)).toEqual(['kept.bin'])
  })

  it('сохраняет баннер сервера', async () => {
    await oldFile('banner.bin')
    mocks.server.mockResolvedValue([{ avatarUrl: null, bannerUrl: '/uploads/banner.bin' }])
    await sweepOnce(dir)
    expect(await readdir(dir)).toEqual(['banner.bin'])
  })

  it('сохраняет файл, прикреплённый между первым запросом и удалением', async () => {
    await oldFile('racing.bin')
    let calls = 0
    mocks.post.mockImplementation(async () => {
      calls++
      // Первая проверка пачки: ссылок нет. Повторная прямо перед unlink: уже есть.
      return calls >= 2 ? [{ attachmentUrl: '/uploads/racing.bin' }] : []
    })
    await sweepOnce(dir)
    expect(await readdir(dir)).toEqual(['racing.bin'])
  })
})
