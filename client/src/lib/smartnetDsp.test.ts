import { describe, expect, it } from 'vitest'
import {
  SMARTNET_BINS,
  SMARTNET_FRAME,
  SMARTNET_HOP,
  SMARTNET_RATE,
  SMARTNET_WINDOW,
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
