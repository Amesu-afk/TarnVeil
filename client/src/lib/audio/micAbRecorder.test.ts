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
    const guarded = new Float32Array(4_800).fill(0.2)
    const bare = new Float32Array(5_000).fill(0.8)
    const originalGuarded = guarded.slice()
    const originalBare = bare.slice()

    const matched = levelMatchMicAb(guarded, bare, 48_000)

    expect(matched.guarded).toHaveLength(4_800)
    expect(matched.bare).toHaveLength(4_800)
    expect(signalRms(matched.guarded)).toBeCloseTo(signalRms(matched.bare), 6)
    expect(matched.guardedGain).toBeCloseTo(2, 6)
    expect(matched.bareGain).toBeCloseTo(0.5, 6)
    expect(guarded).toEqual(originalGuarded)
    expect(bare).toEqual(originalBare)
  })

  it('applies one common ceiling when an impulse would clip', () => {
    const guarded = new Float32Array(4_800).fill(0.1)
    const bare = new Float32Array(4_800).fill(0.2)
    guarded[2_400] = 1

    const matched = levelMatchMicAb(guarded, bare, 48_000)

    expect(Math.max(signalPeak(matched.guarded), signalPeak(matched.bare))).toBeLessThanOrEqual(0.980001)
    expect(matched.guardedGain / matched.bareGain).toBeGreaterThan(1.9)
    expect(matched.guardedGain / matched.bareGain).toBeLessThan(2)
  })

  it('keeps A/B anonymous while exporting one common duration', () => {
    const recording: MicAbRecording = {
      sampleRate: 48_000,
      raw: new Float32Array(600).fill(0.3),
      guarded: new Float32Array(480).fill(0.1),
      bare: new Float32Array(500).fill(0.2),
      inputEvents: [
        { kind: 'pointer', atMs: 2.34567 },
        { kind: 'keyboard', atMs: 8.76543 },
      ],
    }

    const guardedFirst = prepareBlindMicAb(recording, true)
    const bareFirst = prepareBlindMicAb(recording, false)

    expect(guardedFirst.aMode).toBe('guarded')
    expect(guardedFirst.bMode).toBe('bare')
    expect(bareFirst.aMode).toBe('bare')
    expect(bareFirst.bMode).toBe('guarded')
    expect(guardedFirst.durationMs).toBe(10)
    expect(wavDataBytes(guardedFirst.rawWav)).toBe(480 * 2)
    expect(wavDataBytes(guardedFirst.aWav)).toBe(480 * 2)
    expect(wavDataBytes(guardedFirst.bWav)).toBe(480 * 2)
    expect(JSON.parse(guardedFirst.eventsJson)).toMatchObject({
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
