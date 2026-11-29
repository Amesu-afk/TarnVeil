import { describe, expect, it } from 'vitest'
import { filterVisibleChannels, resolveChannelAccess, type ChannelAccessRecord } from './channelAccess'

const channel: ChannelAccessRecord = {
  id: 'voice-private',
  serverId: 'server-1',
  type: 'voice',
  isPrivate: true,
  ownerId: 'owner-1',
}

const member = { userId: 'member-1', isGlobalAdmin: false }
const globalAdmin = { userId: 'global-1', isGlobalAdmin: true }

describe('единая авторизация канала', () => {
  it('приватный канал закрыт для обычного участника', () => {
    expect(resolveChannelAccess(member, channel, 'member')).toMatchObject({ ok: false, status: 403 })
  })

  it.each(['moderator', 'admin'] as const)('приватный канал открыт роли %s', (role) => {
    expect(resolveChannelAccess(member, channel, role)).toMatchObject({
      ok: true,
      role,
      canAccessPrivate: true,
    })
  })

  it('владелец получает effective role owner даже с member membership', () => {
    expect(resolveChannelAccess({ userId: 'owner-1', isGlobalAdmin: false }, channel, 'member')).toMatchObject({
      ok: true,
      role: 'owner',
      canAccessPrivate: true,
    })
  })

  it('глобальный админ без membership видит приватный канал', () => {
    expect(resolveChannelAccess(globalAdmin, channel, null)).toMatchObject({
      ok: true,
      role: null,
      isGlobalAdmin: true,
      canAccessPrivate: true,
    })
  })

  it('публичный voice-канал открыт обычному участнику', () => {
    expect(resolveChannelAccess(member, { ...channel, isPrivate: false }, 'member')).toMatchObject({
      ok: true,
      canAccessPrivate: false,
    })
  })

  it('неучастник не входит даже в публичный канал', () => {
    expect(resolveChannelAccess(member, { ...channel, isPrivate: false }, null)).toMatchObject({
      ok: false,
      status: 403,
    })
  })

  it('глобальный админ без membership входит в публичный канал', () => {
    expect(resolveChannelAccess(globalAdmin, { ...channel, isPrivate: false }, null)).toMatchObject({ ok: true })
  })

  it('неизвестная membership-роль не открывает приватный канал', () => {
    expect(resolveChannelAccess(member, channel, 'unexpected-role')).toMatchObject({ ok: false, status: 403 })
  })
})

describe('фильтрация каналов в join-ответах', () => {
  const channels = [
    { id: 'public', isPrivate: false },
    { id: 'private', isPrivate: true },
  ]

  it('обычному участнику возвращает только публичные каналы', () => {
    expect(filterVisibleChannels(channels, member, channel.ownerId, 'member')).toEqual([channels[0]])
  })

  it('модератору и владельцу возвращает все каналы', () => {
    expect(filterVisibleChannels(channels, member, channel.ownerId, 'moderator')).toEqual(channels)
    expect(filterVisibleChannels(channels, { userId: 'owner-1', isGlobalAdmin: false }, channel.ownerId, 'member')).toEqual(channels)
  })

  it('глобальному админу без membership возвращает все каналы', () => {
    expect(filterVisibleChannels(channels, globalAdmin, channel.ownerId, null)).toEqual(channels)
  })
})
