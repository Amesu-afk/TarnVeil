import { describe, expect, it } from 'vitest'
import {
  levelMatchMicAb,
  prepareBlindMicAb,
  type MicAbRecording,
} from './micAbRecorder'

function signalRms(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / Math.max(1, samples.length))
}

function signalPeak(samples: Float32Array): number {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  return peak
}

function wavDataBytes(wav: ArrayBuffer): number {
  return new DataView(wav).getUint32(40, true)
}

describe('microphone blind A/B preparation', () => {
  it('matches branch loudness without mutating either recording', () => {
    const full = new Float32Array(4_800).fill(0.2)
    const quietOnly = new Float32Array(5_000).fill(0.8)
    const originalFull = full.slice()
    const originalQuiet = quietOnly.slice()

    const matched = levelMatchMicAb(full, quietOnly, 48_000)

    expect(matched.full).toHaveLength(4_800)
    expect(matched.quietOnly).toHaveLength(4_800)
    expect(signalRms(matched.full)).toBeCloseTo(signalRms(matched.quietOnly), 6)
    expect(matched.fullGain).toBeCloseTo(2, 6)
    expect(matched.quietOnlyGain).toBeCloseTo(0.5, 6)
    expect(full).toEqual(originalFull)
    expect(quietOnly).toEqual(originalQuiet)
  })

  it('applies one common ceiling when an impulse would clip', () => {
    const full = new Float32Array(4_800).fill(0.1)
    const quietOnly = new Float32Array(4_800).fill(0.2)
    full[2_400] = 1

    const matched = levelMatchMicAb(full, quietOnly, 48_000)

    expect(Math.max(signalPeak(matched.full), signalPeak(matched.quietOnly))).toBeLessThanOrEqual(0.980001)
    expect(matched.fullGain / matched.quietOnlyGain).toBeGreaterThan(1.9)
    expect(matched.fullGain / matched.quietOnlyGain).toBeLessThan(2)
  })

  it('keeps A/B anonymous while exporting one common duration', () => {
    const recording: MicAbRecording = {
      sampleRate: 48_000,
      raw: new Float32Array(600).fill(0.3),
      full: new Float32Array(480).fill(0.1),
      quietOnly: new Float32Array(500).fill(0.2),
      inputEvents: [
        { kind: 'pointer', atMs: 2.34567 },
        { kind: 'keyboard', atMs: 8.76543 },
      ],
    }

    const quietFirst = prepareBlindMicAb(recording, true)
    const fullFirst = prepareBlindMicAb(recording, false)

    expect(quietFirst.aMode).toBe('quiet-only')
    expect(quietFirst.bMode).toBe('full')
    expect(fullFirst.aMode).toBe('full')
    expect(fullFirst.bMode).toBe('quiet-only')
    expect(quietFirst.durationMs).toBe(10)
    expect(wavDataBytes(quietFirst.rawWav)).toBe(480 * 2)
    expect(wavDataBytes(quietFirst.aWav)).toBe(480 * 2)
    expect(wavDataBytes(quietFirst.bWav)).toBe(480 * 2)
    expect(JSON.parse(quietFirst.eventsJson)).toMatchObject({
      version: 1,
      sampleRate: 48_000,
      durationMs: 10,
      events: [
        { kind: 'pointer', atMs: 2.346 },
        { kind: 'keyboard', atMs: 8.765 },
      ],
    })
  })
})
