import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HEAVY_READ_EVENTS, RATE_LIMITED_EVENTS, UNLIMITED_EVENTS } from './eventPolicy'

// Сторож разбора событий. Ограничение темпа работает по списку имён, а список,
// который никто не сверяет с кодом, тихо отстаёт: новое событие «отправить» просто
// не попадёт под лимит, и об этом никто не узнает до нагрузки.
//
// Поэтому здесь требование сильнее, чем «известные события на месте»: КАЖДОЕ
// зарегистрированное событие обязано лежать ровно в одном из двух списков. Завести
// новое, не решив, ограничивать ли его, нельзя — тест не даст.

const socketDir = fileURLToPath(new URL('.', import.meta.url))

// Именно ctx.on(...) — обвязка из index.ts, через которую проходит лимит.
// socket.on(...) и io.on(...) отсекаются проверкой символа перед `on`.
const REGISTRATION = /(?<![.\w])on\('([a-z_]+)'/g

function registeredEvents(): Set<string> {
  const found = new Set<string>()
  for (const entry of readdirSync(socketDir)) {
    if (!entry.endsWith('.ts') || entry.includes('.test.')) continue
    const source = readFileSync(join(socketDir, entry), 'utf8')
    for (const match of source.matchAll(REGISTRATION)) found.add(match[1])
  }
  return found
}

describe('разбор событий сокета', () => {
  it('каждое событие разобрано ровно один раз', () => {
    const events = registeredEvents()
    const unclassified = [...events].filter(
      (event) => !RATE_LIMITED_EVENTS.has(event) && !UNLIMITED_EVENTS.has(event)
    )
    const inBoth = [...events].filter(
      (event) => RATE_LIMITED_EVENTS.has(event) && UNLIMITED_EVENTS.has(event)
    )

    expect(unclassified).toEqual([])
    expect(inBoth).toEqual([])
  })

  it('в списках нет имён, которых в коде уже нет', () => {
    const events = registeredEvents()
    const stale = [...RATE_LIMITED_EVENTS, ...UNLIMITED_EVENTS.keys()].filter((e) => !events.has(e))

    expect(stale).toEqual([])
  })

  it('видит сами регистрации — иначе сторож проверял бы пустоту', () => {
    const events = registeredEvents()

    // Опорные точки: отправка в личку, отправка в группу и уборка при разрыве.
    expect(events).toContain('dm_send')
    expect(events).toContain('group_dm_send')
    expect(events).toContain('disconnect')
    expect(events.size).toBeGreaterThan(20)
  })

  it('отправка и приглашение в звонок ограничены, а завершение звонка — нет', () => {
    for (const event of ['dm_send', 'group_dm_send', 'call_invite', 'call_invite_group', 'voice_join', 'spatial_join']) {
      expect(RATE_LIMITED_EVENTS.has(event)).toBe(true)
    }
    // Потерянное завершение оставляет звонок висеть у обоих — это хуже лишнего вызова.
    for (const event of ['call_end', 'call_accept', 'call_decline', 'disconnect', 'voice_leave', 'spatial_leave']) {
      expect(RATE_LIMITED_EVENTS.has(event)).toBe(false)
    }
  })

  it('тяжёлые чтения — в неограниченных по записи, но с отдельным per-user лимитом', () => {
    for (const event of ['call_list', 'dm_typing', 'group_dm_typing']) {
      expect(HEAVY_READ_EVENTS.has(event)).toBe(true)
      expect(UNLIMITED_EVENTS.has(event)).toBe(true)
      expect(RATE_LIMITED_EVENTS.has(event)).toBe(false)
    }
  })

  it('у каждого неограниченного события записана причина', () => {
    for (const [event, reason] of UNLIMITED_EVENTS) {
      expect(reason.length, `без причины: ${event}`).toBeGreaterThan(10)
    }
  })
})
