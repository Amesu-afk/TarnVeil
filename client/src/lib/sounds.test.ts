// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { playCallEnd, startRingtone, stopRingtone } from './sounds'

// Рингтон зациклен (loop), а play() асинхронный: старт, запрошенный до отбоя, может
// фактически случиться уже ПОСЛЕ него. Раньше такой старт никто не глушил, и звонок
// звенел до перезагрузки страницы — при том что модалки входящего звонка на экране
// уже не было. Здесь проверяется именно защита от этой гонки.

let element: HTMLAudioElement | null = null
const play = vi.fn(function (this: HTMLAudioElement) {
  // Захват this — здесь суть мока: нужно знать, НА КАКОМ элементе позвали play().
  // eslint-disable-next-line @typescript-eslint/no-this-alias
  element = this
  return Promise.resolve()
})
const pause = vi.fn()

HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement['play']
HTMLMediaElement.prototype.pause = pause as unknown as HTMLMediaElement['pause']

// Фактический старт воспроизведения, о котором браузер сообщает событием 'play'.
function playbackActuallyStarts() {
  element?.dispatchEvent(new Event('play'))
}

describe('рингтон входящего звонка', () => {
  beforeEach(() => {
    stopRingtone()
    play.mockClear()
    pause.mockClear()
  })

  it('глушит воспроизведение, стартовавшее уже после отбоя', () => {
    void startRingtone()
    stopRingtone() // звонок отменили, пока play() ещё не сработал
    pause.mockClear()

    playbackActuallyStarts()

    expect(pause).toHaveBeenCalled()
  })

  it('не глушит звонок, который сейчас должен звенеть', () => {
    void startRingtone()

    playbackActuallyStarts()

    expect(pause).not.toHaveBeenCalled()
  })

  it('звонит вслух, даже если разблокировка автоплея оставила элемент в muted', () => {
    void startRingtone()
    expect(element).not.toBeNull()
    expect(element?.muted).toBe(false)

    element!.muted = true
    void startRingtone()
    expect(element?.muted).toBe(false)
  })

  it('сообщает UI, что автоплей заблокирован, и не бросает', async () => {
    play.mockRejectedValueOnce(new Error('NotAllowedError'))
    await expect(startRingtone()).resolves.toBe(false)
    await expect(startRingtone()).resolves.toBe(true)
  })
})

describe('сигнал завершения звонка', () => {
  beforeEach(() => {
    stopRingtone()
    play.mockClear()
    pause.mockClear()
  })

  it('проигрывает короткий сигнал один раз и повторно использует тот же элемент', () => {
    playCallEnd()
    const audio = element!
    expect(audio.src).toContain('call-end.wav')
    expect(audio.loop).toBe(false)
    expect(audio.volume).toBe(0.55)
    audio.currentTime = 0.2
    audio.muted = true

    playCallEnd()

    expect(element).toBe(audio)
    expect(audio.currentTime).toBe(0)
    expect(audio.muted).toBe(false)
  })

  it('разблокировка первым жестом не прерывает сигнал, запущенный тем же жестом', async () => {
    window.dispatchEvent(new Event('pointerdown'))
    playCallEnd()
    const audio = element!
    await Promise.resolve()

    expect(pause.mock.contexts).not.toContain(audio)
    expect(audio.muted).toBe(false)
  })

  it('переносит отказ автоплея без ошибки и позволяет повторить воспроизведение', async () => {
    play.mockRejectedValueOnce(new Error('NotAllowedError'))
    expect(() => playCallEnd()).not.toThrow()
    await Promise.resolve()
    playCallEnd()
    expect(play).toHaveBeenCalledTimes(2)
  })
})
