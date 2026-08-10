import { describe, expect, it } from 'vitest'
import { encodeMonoWav } from './noiseDataset'

function ascii(view: DataView, offset: number, length: number) {
  return Array.from({ length }, (_, index) => String.fromCharCode(view.getUint8(offset + index))).join('')
}

describe('encodeMonoWav', () => {
  it('encodes a valid 48 kHz mono PCM WAV header', () => {
    const wav = encodeMonoWav(new Float32Array([0, 0.5, -0.5]), 48000)
    const view = new DataView(wav)

    expect(ascii(view, 0, 4)).toBe('RIFF')
    expect(ascii(view, 8, 4)).toBe('WAVE')
    expect(ascii(view, 36, 4)).toBe('data')
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(48000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(6)
    expect(wav.byteLength).toBe(50)
  })

  it('clips samples to signed 16-bit PCM', () => {
    const view = new DataView(encodeMonoWav(new Float32Array([-2, 2]), 48000))
    expect(view.getInt16(44, true)).toBe(-32768)
    expect(view.getInt16(46, true)).toBe(32767)
  })
})
