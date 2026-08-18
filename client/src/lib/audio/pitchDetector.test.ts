import { describe, expect, it } from 'vitest'
import { detectPitch, PitchTracker, spectralCentroid, ToneTracker } from './pitchDetector'

const RATE = 48_000

function tone(hz: number, samples = 4096, amplitude = 0.3): Float32Array {
  const out = new Float32Array(samples)
  for (let index = 0; index < samples; index++) {
    out[index] = amplitude * Math.sin((2 * Math.PI * hz * index) / RATE)
  }
  return out
}

// A vowel: a weak fundamental under much louder harmonics. This is the case the
// loudest-FFT-bin approach gets wrong, so it is the case worth testing.
function vowel(f0: number, samples = 4096): Float32Array {
  const out = new Float32Array(samples)
  const partials: Array<[number, number]> = [[1, 0.1], [2, 0.4], [3, 0.5], [4, 0.25]]
  for (let index = 0; index < samples; index++) {
    let value = 0
    for (const [harmonic, gain] of partials) {
      value += gain * Math.sin((2 * Math.PI * f0 * harmonic * index) / RATE)
    }
    out[index] = value
  }
  return out
}

function noise(samples = 4096, amplitude = 0.3): Float32Array {
  const out = new Float32Array(samples)
  let seed = 12345
  for (let index = 0; index < samples; index++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    out[index] = ((seed / 0x7fffffff) * 2 - 1) * amplitude
  }
  return out
}

describe('detectPitch', () => {
  it('reads a pure tone to within a hertz', () => {
    for (const hz of [110, 220, 440, 880]) {
      const reading = detectPitch(tone(hz), RATE)
      expect(reading).not.toBeNull()
      expect(reading!.hz).toBeCloseTo(hz, 0)
      expect(reading!.clarity).toBeGreaterThan(0.9)
    }
  })

  it('finds the fundamental of a vowel, not its loudest harmonic', () => {
    const reading = detectPitch(vowel(120), RATE)
    expect(reading).not.toBeNull()
    expect(reading!.hz).toBeGreaterThan(115)
    expect(reading!.hz).toBeLessThan(125)
  })

  it('survives a missing second harmonic and a fundamental five times quieter', () => {
    // The case the first version of this got wrong: components only at f0 and
    // 3*f0, the fundamental at a fifth of the harmonic's amplitude. It read 361.
    const samples = new Float32Array(4096)
    for (let index = 0; index < samples.length; index++) {
      samples[index] =
        0.1 * Math.sin((2 * Math.PI * 120 * index) / RATE) +
        0.5 * Math.sin((2 * Math.PI * 360 * index) / RATE)
    }
    const reading = detectPitch(samples, RATE)
    expect(reading).not.toBeNull()
    expect(reading!.hz).toBeGreaterThan(115)
    expect(reading!.hz).toBeLessThan(125)
  })

  it('beats whole-sample resolution', () => {
    // 1000 Hz is 48 samples exactly; 1010 Hz is 47.52, which rounds to the same
    // lag. Without interpolation both would read 1000.
    const reading = detectPitch(tone(1010), RATE)
    expect(reading).not.toBeNull()
    expect(reading!.hz).toBeGreaterThan(1005)
    expect(reading!.hz).toBeLessThan(1015)
  })

  it('reports low clarity on noise', () => {
    const reading = detectPitch(noise(), RATE)
    if (reading) expect(reading.clarity).toBeLessThan(0.75)
  })

  it('returns nothing for silence', () => {
    expect(detectPitch(new Float32Array(4096), RATE)).toBeNull()
  })

  it('returns nothing when the buffer is too short for the lowest pitch', () => {
    expect(detectPitch(tone(110, 512), RATE, { minHz: 50 })).toBeNull()
  })

  it('respects the requested range', () => {
    expect(detectPitch(tone(110), RATE, { minHz: 200, maxHz: 2000 })?.hz).not.toBeCloseTo(110, 0)
  })
})

describe('spectralCentroid', () => {
  const BIN_HZ = 48_000 / 4096

  function spectrum(shape: (hz: number) => number): Float32Array {
    const db = new Float32Array(2049)
    for (let bin = 0; bin < db.length; bin++) {
      const level = shape(bin * BIN_HZ)
      db[bin] = level > 0 ? 20 * Math.log10(level) : -140
    }
    return db
  }

  it('sits on a single peak', () => {
    const db = spectrum((hz) => (Math.abs(hz - 5000) < 100 ? 1 : 0))
    expect(spectralCentroid(db, BIN_HZ)!).toBeGreaterThan(4800)
    expect(spectralCentroid(db, BIN_HZ)!).toBeLessThan(5200)
  })

  it('lands between two equal peaks', () => {
    const db = spectrum((hz) =>
      Math.abs(hz - 2000) < 100 || Math.abs(hz - 8000) < 100 ? 1 : 0,
    )
    expect(spectralCentroid(db, BIN_HZ)!).toBeGreaterThan(4500)
    expect(spectralCentroid(db, BIN_HZ)!).toBeLessThan(5500)
  })

  it('is not dragged upwards by the empty tail', () => {
    // Most bins carry nothing. Counted unweighted they would outvote the signal
    // and pull the answer towards the middle of the spectrum.
    const db = spectrum((hz) => (Math.abs(hz - 1000) < 100 ? 1 : 0.000001))
    expect(spectralCentroid(db, BIN_HZ)!).toBeLessThan(1500)
  })

  it('returns nothing for an empty spectrum', () => {
    // AnalyserNode clamps to its own minDecibels, so silence arrives as exactly
    // that value - the mic test opens the floor to -150 and this must match.
    expect(spectralCentroid(new Float32Array(2049).fill(-150), BIN_HZ)).toBeNull()
  })

  it('still answers for a transient whose every bin sits under the default floor', () => {
    // A 60-sample click spread over 2049 bins puts each one near -110 dB. With
    // the guard at the AnalyserNode default of -100 this returned nothing, which
    // is what hid quiet clicks from the readout.
    const db = new Float32Array(2049).fill(-150)
    for (let bin = 250; bin < 700; bin++) db[bin] = -110
    expect(spectralCentroid(db, BIN_HZ)).not.toBeNull()
  })

  it('gives the same answer when the same sound is quieter', () => {
    const loud = spectrum((hz) => (Math.abs(hz - 4000) < 400 ? 1 : 0.0001))
    const quiet = new Float32Array(loud.length)
    for (let bin = 0; bin < loud.length; bin++) quiet[bin] = loud[bin] - 35
    expect(spectralCentroid(quiet, BIN_HZ)!).toBeCloseTo(spectralCentroid(loud, BIN_HZ)!, 0)
  })
})

describe('ToneTracker', () => {
  const BIN_HZ = 48_000 / 4096
  const quietSpectrum = new Float32Array(2049).fill(-140)

  function clickSpectrum(): Float32Array {
    const db = new Float32Array(2049)
    for (let bin = 0; bin < db.length; bin++) {
      const hz = bin * BIN_HZ
      db[bin] = hz > 3000 && hz < 8000 ? -30 : -140
    }
    return db
  }

  it('reports a pitch as pitched', () => {
    const tracker = new ToneTracker()
    const reading = tracker.update(tone(150), quietSpectrum, RATE, BIN_HZ)
    expect(reading?.pitched).toBe(true)
    expect(reading!.hz).toBeCloseTo(150, 0)
  })

  it('reports an unpitched transient by where its energy sits', () => {
    const tracker = new ToneTracker()
    // A single spike: loud at its peak, near-silent on average - the shape that
    // an RMS gate misses entirely.
    const click = new Float32Array(4096)
    click[2000] = 0.02
    const reading = tracker.update(click, clickSpectrum(), RATE, BIN_HZ)
    expect(reading?.pitched).toBe(false)
    expect(reading!.hz).toBeGreaterThan(3000)
    expect(reading!.hz).toBeLessThan(8000)
  })

  it('holds a transient long enough to be read', () => {
    const tracker = new ToneTracker(0.0016, 3)
    const click = new Float32Array(4096)
    click[2000] = 0.02
    tracker.update(click, clickSpectrum(), RATE, BIN_HZ)
    const silence = new Float32Array(4096)
    expect(tracker.update(silence, quietSpectrum, RATE, BIN_HZ)?.pitched).toBe(false)
    expect(tracker.update(silence, quietSpectrum, RATE, BIN_HZ)?.pitched).toBe(false)
    expect(tracker.update(silence, quietSpectrum, RATE, BIN_HZ)?.pitched).toBe(false)
    expect(tracker.update(silence, quietSpectrum, RATE, BIN_HZ)).toBeNull()
  })

  it('says nothing when nothing is happening', () => {
    const tracker = new ToneTracker()
    expect(tracker.update(new Float32Array(4096), quietSpectrum, RATE, BIN_HZ)).toBeNull()
  })

  it('prefers pitch over spectral centre when both are available', () => {
    const tracker = new ToneTracker()
    const reading = tracker.update(tone(200), clickSpectrum(), RATE, BIN_HZ)
    expect(reading?.pitched).toBe(true)
  })
})

describe('PitchTracker', () => {
  it('smooths towards a steady reading', () => {
    const tracker = new PitchTracker()
    expect(tracker.update({ hz: 100, clarity: 1 })).toBeCloseTo(100, 5)
    const second = tracker.update({ hz: 110, clarity: 1 })!
    expect(second).toBeGreaterThan(100)
    expect(second).toBeLessThan(110)
  })

  it('holds the last value through a brief unvoiced gap', () => {
    const tracker = new PitchTracker(0.25, 3)
    tracker.update({ hz: 200, clarity: 1 })
    expect(tracker.update(null)).toBeCloseTo(200, 5)
    expect(tracker.update(null)).toBeCloseTo(200, 5)
    expect(tracker.update(null)).toBeCloseTo(200, 5)
    expect(tracker.update(null)).toBeNull()
  })

  it('ignores low-clarity readings rather than averaging them in', () => {
    const tracker = new PitchTracker()
    tracker.update({ hz: 200, clarity: 1 })
    expect(tracker.update({ hz: 900, clarity: 0.1 })).toBeCloseTo(200, 5)
  })

  it('jumps rather than glides when the detector slips an octave', () => {
    const tracker = new PitchTracker()
    tracker.update({ hz: 100, clarity: 1 })
    expect(tracker.update({ hz: 200, clarity: 1 })).toBeCloseTo(200, 5)
  })

  it('forgets everything on reset', () => {
    const tracker = new PitchTracker()
    tracker.update({ hz: 200, clarity: 1 })
    tracker.reset()
    expect(tracker.update(null)).toBeNull()
  })
})
