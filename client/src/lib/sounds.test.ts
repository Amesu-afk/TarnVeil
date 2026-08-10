// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { startRingtone, stopRingtone } from './sounds'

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
    startRingtone()
    stopRingtone() // звонок отменили, пока play() ещё не сработал
    pause.mockClear()

    playbackActuallyStarts()

    expect(pause).toHaveBeenCalled()
  })

  it('не глушит звонок, который сейчас должен звенеть', () => {
    startRingtone()

    playbackActuallyStarts()

    expect(pause).not.toHaveBeenCalled()
  })

  it('звонит вслух, даже если разблокировка автоплея оставила элемент в muted', () => {
    startRingtone()
    expect(element).not.toBeNull()
    expect(element?.muted).toBe(false)

    element!.muted = true
    startRingtone()
    expect(element?.muted).toBe(false)
  })
})
