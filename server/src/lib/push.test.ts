import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  countTokens: vi.fn(),
  deleteTokens: vi.fn(),
  sendEachForMulticast: vi.fn()
}))

vi.mock('./prisma', () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    pushToken: { count: mocks.countTokens, deleteMany: mocks.deleteTokens }
  }
}))
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn() }))
vi.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ sendEachForMulticast: mocks.sendEachForMulticast })
}))
vi.mock('fs', () => ({
  existsSync: () => true,
  readFileSync: () => '{}'
}))

import { hasPushTarget, sendPushToUser, type PushCategory } from './push'

const payload = { title: 'Заголовок', body: 'Текст' }
const user = () => ({
  bannedAt: null as Date | null,
  bannedUntil: null as Date | null,
  dndEnabled: false,
  notifyDm: true,
  notifyMention: true,
  notifyCall: true,
  notifyEvent: true,
  pushTokens: [{ token: 'device-token', platform: 'android' }]
})

describe('sendPushToUser: баны и DND', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue(user())
    mocks.countTokens.mockResolvedValue(1)
    mocks.sendEachForMulticast.mockResolvedValue({ responses: [{ success: true }] })
    mocks.deleteTokens.mockResolvedValue({ count: 0 })
  })

  it.each(['dm', 'mention', 'call', 'event', 'security'] as PushCategory[])(
    'глобальный бессрочный бан подавляет категорию %s',
    async (category) => {
      mocks.findUser.mockResolvedValue({ ...user(), bannedAt: new Date() })
      await sendPushToUser('user-id', payload, category)
      expect(mocks.sendEachForMulticast).not.toHaveBeenCalled()
    }
  )

  it('активный временный глобальный бан тоже подавляет push', async () => {
    mocks.findUser.mockResolvedValue({
      ...user(),
      bannedAt: new Date(Date.now() - 60_000),
      bannedUntil: new Date(Date.now() + 60_000)
    })
    await sendPushToUser('user-id', payload, 'mention')
    expect(mocks.sendEachForMulticast).not.toHaveBeenCalled()
  })

  it('истёкший глобальный бан не подавляет push', async () => {
    mocks.findUser.mockResolvedValue({
      ...user(),
      bannedAt: new Date(Date.now() - 120_000),
      bannedUntil: new Date(Date.now() - 60_000)
    })
    await sendPushToUser('user-id', payload, 'mention')
    expect(mocks.sendEachForMulticast).toHaveBeenCalledTimes(1)
  })

  it('DND подавляет обычную категорию', async () => {
    mocks.findUser.mockResolvedValue({ ...user(), dndEnabled: true })
    await sendPushToUser('user-id', payload, 'dm')
    expect(mocks.sendEachForMulticast).not.toHaveBeenCalled()
  })

  it('security push отправляется даже при DND', async () => {
    mocks.findUser.mockResolvedValue({ ...user(), dndEnabled: true })
    await sendPushToUser('user-id', payload, 'security')
    expect(mocks.sendEachForMulticast).toHaveBeenCalledTimes(1)
  })

  it('security push всё равно требует наличие токенов', async () => {
    mocks.findUser.mockResolvedValue({ ...user(), dndEnabled: true, pushTokens: [] })
    await sendPushToUser('user-id', payload, 'security')
    expect(mocks.sendEachForMulticast).not.toHaveBeenCalled()
  })

  it('hasPushTarget не считает забаненного пользователя достижимым для звонка', async () => {
    mocks.findUser.mockResolvedValue({ ...user(), bannedAt: new Date() })
    expect(await hasPushTarget('user-id')).toBe(false)
    expect(mocks.countTokens).not.toHaveBeenCalled()
  })

  it('hasPushTarget снова доступен после истечения глобального бана', async () => {
    mocks.findUser.mockResolvedValue({
      ...user(),
      bannedAt: new Date(Date.now() - 120_000),
      bannedUntil: new Date(Date.now() - 60_000)
    })
    expect(await hasPushTarget('user-id')).toBe(true)
  })
})
