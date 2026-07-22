import { describe, expect, it } from 'vitest'
import { canPunish, roleRank } from './perms'

// Иерархия наказаний внутри сообщества: наказать можно только того, кто ниже тебя.
// Покрыта чистая часть perms; serverRole/isUserMuted/isUserBanned ходят в БД.

describe('roleRank', () => {
  it('расставляет роли по старшинству', () => {
    expect(roleRank('owner')).toBeLessThan(roleRank('admin'))
    expect(roleRank('admin')).toBeLessThan(roleRank('moderator'))
    expect(roleRank('moderator')).toBeLessThan(roleRank('member'))
  })

  // Неизвестная роль и «не участник» получают самый низкий ранг — безопасный
  // дефолт: опечатка в роли не даёт прав, а отнимает их.
  it('неизвестную роль и отсутствие роли считает низшим рангом', () => {
    expect(roleRank(null)).toBe(roleRank('member'))
    expect(roleRank('superadmin')).toBe(roleRank('member'))
    expect(roleRank('')).toBe(roleRank('member'))
    expect(roleRank('OWNER')).toBe(roleRank('member')) // регистр значим
  })
})

describe('canPunish', () => {
  it('владелец может наказать любого ниже себя', () => {
    expect(canPunish('owner', 'admin')).toBe(true)
    expect(canPunish('owner', 'moderator')).toBe(true)
    expect(canPunish('owner', 'member')).toBe(true)
  })

  it('администратор может наказать модератора и участника', () => {
    expect(canPunish('admin', 'moderator')).toBe(true)
    expect(canPunish('admin', 'member')).toBe(true)
  })

  it('модератор может наказать только участника', () => {
    expect(canPunish('moderator', 'member')).toBe(true)
    expect(canPunish('moderator', 'admin')).toBe(false)
    expect(canPunish('moderator', 'owner')).toBe(false)
  })

  // Равные не властны друг над другом — иначе два админа могли бы «расстрелять»
  // друг друга, а модератор снять другого модератора.
  it.each(['owner', 'admin', 'moderator', 'member'])('%s не может наказать равного себе', (role) => {
    expect(canPunish(role, role)).toBe(false)
  })

  it('нижестоящий не может наказать вышестоящего', () => {
    expect(canPunish('member', 'moderator')).toBe(false)
    expect(canPunish('member', 'owner')).toBe(false)
    expect(canPunish('admin', 'owner')).toBe(false)
  })

  it('не-участник не может наказать никого', () => {
    expect(canPunish(null, 'member')).toBe(false)
    expect(canPunish(null, 'owner')).toBe(false)
    expect(canPunish(null, null)).toBe(false)
  })

  // Владелец сообщества единственный, кого не может тронуть никто из своих.
  it.each(['admin', 'moderator', 'member', null])('%s не может наказать владельца', (role) => {
    expect(canPunish(role, 'owner')).toBe(false)
  })
})
