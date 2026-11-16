import { describe, expect, it } from 'vitest'
import { Fft } from './fft'

function tone(length: number, hz: number, rate: number, amplitude = 0.5): Float32Array {
  const data = new Float32Array(length)
  for (let i = 0; i < length; i++) data[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return data
}

describe('БПФ', () => {
  it('прямое и обратное преобразование возвращают исходный сигнал', () => {
    const fft = new Fft(64)
    const source = tone(64, 3, 64)
    const re = Float32Array.from(source)
    const im = new Float32Array(64)
    fft.transform(re, im)
    fft.transform(re, im, true)
    for (let i = 0; i < 64; i++) expect(re[i] / 64).toBeCloseTo(source[i], 5)
  })

  it('находит частоту одиночного тона', () => {
    const fft = new Fft(64)
    const re = Float32Array.from(tone(64, 8, 64))
    const im = new Float32Array(64)
    fft.transform(re, im)
    let loudest = 0
    let loudestBin = 0
    for (let bin = 1; bin < 32; bin++) {
      const magnitude = Math.hypot(re[bin], im[bin])
      if (magnitude > loudest) {
        loudest = magnitude
        loudestBin = bin
      }
    }
    expect(loudestBin).toBe(8)
  })
})
