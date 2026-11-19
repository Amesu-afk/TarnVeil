import { beforeEach, describe, expect, it } from 'vitest'
import { WRITE_LIMIT, forgetWriteLimit, resetWriteLimits, takeWriteToken } from './writeRateLimit'

// Ведро токенов на пользователя для событий, которые пишут в БД и шлют пуши.
// Ошибиться тут дорого в обе стороны: слишком мягко — потолок не защищает, слишком
// строго — живой человек упирается в него посреди разговора и не понимает почему.

describe('лимит записывающих событий', () => {
  beforeEach(resetWriteLimits)

  it('пропускает накопленный запас разом — человек вставляет подряд несколько сообщений', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) {
      expect(takeWriteToken('u1', now).allowed).toBe(true)
    }
  })

  it('за запасом отказывает и говорит, сколько ждать', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) takeWriteToken('u1', now)

    const denied = takeWriteToken('u1', now)
    expect(denied.allowed).toBe(false)
    // Срок не «когда-нибудь»: он уходит человеку в текст ошибки, и ноль там читался бы
    // как «повтори прямо сейчас» — то есть как приглашение долбить дальше.
    expect(denied.retryAfterMs).toBeGreaterThan(0)
    expect(denied.retryAfterMs).toBeLessThanOrEqual(1000)
  })

  it('восстанавливается ровно с заявленной скоростью', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) takeWriteToken('u1', now)
    expect(takeWriteToken('u1', now).allowed).toBe(false)

    const second = now + 1000
    for (let i = 0; i < WRITE_LIMIT.PER_SECOND; i += 1) {
      expect(takeWriteToken('u1', second).allowed).toBe(true)
    }
    expect(takeWriteToken('u1', second).allowed).toBe(false)
  })

  it('не пропускает двойную порцию на границе секунды', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) takeWriteToken('u1', now)

    // Оконный счётчик здесь сбросился бы дважды подряд и пропустил бы 2 × PER_SECOND.
    // Непрерывное пополнение обязано отдать ровно PER_SECOND за секунду, как бы часто
    // ни спрашивали.
    let passed = 0
    for (let ms = 1; ms <= 1000; ms += 1) {
      if (takeWriteToken('u1', now + ms).allowed) passed += 1
    }
    expect(passed).toBe(WRITE_LIMIT.PER_SECOND)
  })

  it('считает по пользователю, а не по соединению — иначе потолок множится на число вкладок', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) takeWriteToken('u1', now)

    expect(takeWriteToken('u1', now).allowed).toBe(false)
    // Другой человек не должен страдать от соседа.
    expect(takeWriteToken('u2', now).allowed).toBe(true)
  })

  it('дольше запаса не копит — сутки молчания не дают выпустить шторм', () => {
    const now = Date.now()
    takeWriteToken('u1', now)

    const day = now + 24 * 60 * 60 * 1000
    let passed = 0
    while (takeWriteToken('u1', day).allowed) passed += 1
    expect(passed).toBe(WRITE_LIMIT.BURST)
  })

  it('забывает ведро конкретного пользователя', () => {
    const now = Date.now()
    for (let i = 0; i < WRITE_LIMIT.BURST; i += 1) takeWriteToken('u1', now)
    expect(takeWriteToken('u1', now).allowed).toBe(false)
    forgetWriteLimit('u1')
    expect(takeWriteToken('u1', now).allowed).toBe(true)
  })

  it('чистит старые вёдра даже при небольшом числе пользователей', () => {
    const now = Date.now()
    takeWriteToken('old', now)
    // Через минуту уборка запускается независимо от размера карты.
    takeWriteToken('new', now + 60_000)
    let passed = 0
    const later = now + 120_000
    while (takeWriteToken('old', later).allowed) passed += 1
    expect(passed).toBe(WRITE_LIMIT.BURST)
  })

  it('не копит вёдра тех, кто давно замолчал', () => {
    const now = Date.now()
    for (let i = 0; i < 1500; i += 1) takeWriteToken(`u${i}`, now)

    // Забытый пользователь снова получает полный запас — значит, его ведро выброшено,
    // а не хранится вечно. Проверяем через поведение, а не через внутренности модуля.
    const later = now + 60_000
    takeWriteToken('свежий', later)
    let passed = 0
    while (takeWriteToken('u0', later).allowed) passed += 1
    expect(passed).toBe(WRITE_LIMIT.BURST)
  })
})
