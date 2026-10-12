import { describe, expect, it } from 'vitest'
import {
  SMARTNET_BINS,
  SMARTNET_FRAME,
  SMARTNET_HOP,
  SMARTNET_RATE,
  SMARTNET_WINDOW,
  RawRing,
  SmartNetStft,
  smartnetWindow,
} from './smartnetDsp'

function tone(length: number, frequency: number): Float32Array {
  const output = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    output[i] = 0.35 * Math.sin((2 * Math.PI * frequency * i) / SMARTNET_RATE)
  }
  return output
}

describe('SmartNet streaming STFT', () => {
  it('matches the training window contract', () => {
    const window = smartnetWindow()
    const pad = (SMARTNET_FRAME - SMARTNET_WINDOW) / 2
    expect(window.length).toBe(SMARTNET_FRAME)
    expect(window[pad]).toBeCloseTo(0, 7)
    expect(window[pad + SMARTNET_WINDOW / 2]).toBeCloseTo(1, 7)
    expect(window[pad - 1]).toBe(0)
    expect(window[pad + SMARTNET_WINDOW]).toBe(0)
  })

  it('reconstructs an unchanged spectrum with the fixed causal delay', () => {
    const source = tone(SMARTNET_HOP * 80, 730)
    const restored = new Float32Array(source.length)
    const spectrum = new Float32Array(SMARTNET_BINS * 2)
    const output = new Float32Array(SMARTNET_HOP)
    const framer = new SmartNetStft()
    for (let offset = 0; offset + SMARTNET_HOP <= source.length; offset += SMARTNET_HOP) {
      framer.analyze(source.subarray(offset, offset + SMARTNET_HOP), spectrum)
      framer.synthesize(spectrum, output)
      restored.set(output, offset)
    }

    const expectedDelay = SMARTNET_FRAME - SMARTNET_HOP
    const from = SMARTNET_FRAME * 3
    const to = source.length - SMARTNET_FRAME * 2
    for (let i = from; i < to; i++) {
      expect(restored[i]).toBeCloseTo(source[i - expectedDelay], 3)
    }
  })
})

describe('RawRing (аварийный проход)', () => {
  const quantum = 128

  it('отдаёт сырой звук, задержанный ровно на заданную величину', () => {
    const ring = new RawRing(4096)
    // Пишем рампу поблочно по кванту: значение = глобальный индекс отсчёта.
    let n = 0
    for (let b = 0; b < 20; b++) {
      const block = new Float32Array(quantum)
      for (let i = 0; i < quantum; i++) block[i] = n++
      ring.push(block)
    }
    const out = new Float32Array(quantum)
    const delay = 480 // задержка в отсчётах
    expect(ring.readDelayed(out, delay)).toBe(true)
    // Delay is relative to the beginning of the current quantum.
    for (let i = 0; i < quantum; i++) expect(out[i]).toBe(n - quantum - delay + i)
  })

  it('отказывает, если истории для полного кванта мало', () => {
    const ring = new RawRing(4096)
    const out = new Float32Array(quantum)
    ring.push(new Float32Array(quantum).fill(1))
    expect(ring.readDelayed(out, 64)).toBe(false)   // нужен текущий квант + 64 отсчёта
    expect(ring.readDelayed(out, 5000)).toBe(false) // истории столько нет
    expect(out.every((v) => v === 0)).toBe(true)     // выход не тронут при отказе
  })

  it('reads absolute positions across wraparound and pads only the pre-capture past', () => {
    const ring = new RawRing(512), out = new Float32Array(128)
    ring.push(Float32Array.from({ length: 768 }, (_, i) => i))
    expect(ring.readAt(out, 400)).toBe(true)
    expect(Array.from(out)).toEqual(Array.from({ length: 128 }, (_, i) => 400 + i))
    expect(ring.readAt(out, 0)).toBe(false)
    ring.reset(); ring.push(new Float32Array(128).fill(.2))
    expect(ring.readAt(out, -64)).toBe(true)
    expect(out.slice(0, 64).every(x => x === 0)).toBe(true)
    expect(out.slice(64).every(x => Math.abs(x - .2) < 1e-7)).toBe(true)
  })

  it('непрерывен на стыке блоков — без скачка во времени', () => {
    const ring = new RawRing(4096)
    let n = 0
    const push = () => { const b = new Float32Array(quantum); for (let i = 0; i < quantum; i++) b[i] = n++; ring.push(b) }
    for (let b = 0; b < 30; b++) push()
    const delay = 960
    const a = new Float32Array(quantum)
    ring.readDelayed(a, delay)
    push() // прошёл ещё один квант реального времени
    const c = new Float32Array(quantum)
    ring.readDelayed(c, delay)
    // Второе чтение продолжает первое ровно на квант позже: стык непрерывен.
    expect(c[0]).toBe(a[0] + quantum)
  })
})
