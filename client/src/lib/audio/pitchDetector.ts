// Fundamental frequency of what the microphone is hearing, for the mic test.
//
// The obvious way - take the loudest FFT bin - reads back the wrong number for a
// voice. Speech energy peaks at whichever harmonic the vocal tract happens to be
// boosting, so a man speaking at 110 Hz shows up as 330 or 550 depending on the
// vowel, jumping around while the pitch is steady. The analyser already in the
// mic test is worse still for this: at fftSize 512 its bins are 94 Hz apart,
// which is wider than the entire male speaking range.
//
// So this works in the time domain, on the cumulative mean normalised difference
// function from YIN: for every candidate period, how different is the signal from
// itself one period later. A real period gives a deep trough; a harmonic does
// not, which is exactly the confusion the FFT falls into. The trough is refined
// by parabolic interpolation so the answer is not quantised to whole samples -
// at 48 kHz one sample is already 4 Hz of error at 440 Hz, and 30 Hz at 1 kHz.
//
// `clarity` is 1 minus the depth of that trough: near 1 for a clear tone or a
// voiced vowel, low for noise, a whisper or a consonant. The caller shows a
// number only when it is high enough to mean something.

export interface PitchReading {
  hz: number
  clarity: number
}

export interface PitchOptions {
  minHz?: number
  maxHz?: number
  // Below this the trough is not a period, it is noise that happens to dip.
  threshold?: number
  // Silence has no pitch, and dividing by its energy produces confident nonsense.
  minRms?: number
}

export function detectPitch(
  samples: Float32Array,
  sampleRate: number,
  options: PitchOptions = {},
): PitchReading | null {
  const minHz = options.minHz ?? 50
  const maxHz = options.maxHz ?? 2000
  const threshold = options.threshold ?? 0.2
  // -56 dBFS. Low enough for a quiet voice; below this the difference function is
  // shaped by the microphone's own noise and `clarity` stops meaning anything.
  const minRms = options.minRms ?? 0.0016

  let energy = 0
  for (let index = 0; index < samples.length; index++) energy += samples[index] * samples[index]
  const rms = Math.sqrt(energy / samples.length)
  if (rms < minRms) return null

  const minLag = Math.max(2, Math.floor(sampleRate / maxHz))
  const maxLag = Math.floor(sampleRate / minHz)
  // Two full periods must fit, or the difference function is comparing a period
  // against padding and every long lag looks like a perfect match.
  if (samples.length < 2 * maxLag) return null
  const window = samples.length - maxLag

  const difference = new Float32Array(maxLag + 1)
  for (let lag = minLag; lag <= maxLag; lag++) {
    let total = 0
    for (let index = 0; index < window; index++) {
      const delta = samples[index] - samples[index + lag]
      total += delta * delta
    }
    difference[lag] = total
  }

  // Cumulative mean normalisation: divide each lag by the running average of the
  // lags before it. This is what stops the trivial trough at lag 0 from winning
  // and what makes a single absolute threshold meaningful across levels.
  const normalised = new Float32Array(maxLag + 1)
  normalised[0] = 1
  let running = 0
  for (let lag = 1; lag <= maxLag; lag++) {
    running += difference[lag]
    normalised[lag] = running > 0 ? (difference[lag] * lag) / running : 1
  }

  let chosen = -1
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (normalised[lag] < threshold) {
      // Walk to the bottom of this trough rather than taking its first sample:
      // the first lag under the threshold is on the shoulder, and the octave
      // error this causes is the classic way a pitch detector reads double.
      while (lag + 1 <= maxLag && normalised[lag + 1] < normalised[lag]) lag++
      chosen = lag
      break
    }
  }
  if (chosen < 0) {
    // Nothing crossed the threshold. Fall back to the shallowest trough so a
    // noisy but real tone still reads, and let clarity say how much to trust it.
    let best = minLag
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (normalised[lag] < normalised[best]) best = lag
    }
    chosen = best
  }

  chosen = preferLongestPeriod(normalised, chosen, maxLag)
  const refined = interpolate(normalised, chosen, minLag, maxLag)
  if (refined <= 0) return null
  const hz = sampleRate / refined
  if (hz < minHz || hz > maxHz) return null
  return { hz, clarity: Math.max(0, Math.min(1, 1 - normalised[chosen])) }
}

// A voice whose fundamental is much weaker than one of its harmonics - which is
// most vowels, and all of them on a small microphone - dips below the threshold
// at the harmonic's period first, and the answer comes back two or three times
// too high. The true period is always a whole multiple of the one that was
// found, so each multiple is checked: if it dips nearly as deep, it is the real
// period and the shorter one was a harmonic.
//
// The check cannot simply prefer the longest multiple: every multiple of a
// period is also a period, so that rule halves the pitch of any clean tone. What
// separates the two cases is how deep the first trough is. A true fundamental
// leaves almost nothing behind - the signal really does repeat - while a
// harmonic mistaken for one leaves the fundamental's own energy unmatched, so its
// trough is shallower. Only when the trough is shallow is a multiple considered,
// and only if it is strictly deeper.
function preferLongestPeriod(values: Float32Array, found: number, maxLag: number): number {
  const CONVINCING = 0.05
  if (values[found] < CONVINCING) return found
  let best = found
  for (let multiple = 2; multiple * found <= maxLag; multiple++) {
    const candidate = multiple * found
    // The trough may sit a sample either side of the exact multiple.
    let local = candidate
    for (let offset = -2; offset <= 2; offset++) {
      const lag = candidate + offset
      if (lag > 0 && lag <= maxLag && values[lag] < values[local]) local = lag
    }
    if (values[local] < values[best]) best = local
  }
  return best
}

function interpolate(values: Float32Array, at: number, low: number, high: number): number {
  if (at <= low || at >= high) return at
  const before = values[at - 1]
  const here = values[at]
  const after = values[at + 1]
  const divisor = 2 * (2 * here - after - before)
  if (divisor === 0) return at
  return at + (after - before) / divisor
}

// Where the energy of an unpitched sound sits, which is the only "frequency" a
// click has. A mouse click is an aperiodic impulse: it has no period, so a pitch
// detector rightly refuses it, and lowering the pitch detector's thresholds only
// makes it print noise. Its centre of spectral mass, though, is stable - measured
// over sixty clicks from the owner's own microphone, 5379 Hz with an 10-90 %
// spread of 4251-6231 Hz.
//
// The peak bin is not usable for this: over the same sixty clicks it ranged from
// 1050 to 7088 Hz, because a broadband impulse has no single dominant bin and
// whichever one wins is decided by the room.
//
// `db` is what AnalyserNode.getFloatFrequencyData writes: magnitude in dBFS per
// bin. Bins are kept relative to the loudest one rather than against a fixed
// level, so the answer does not move when the same sound is louder or quieter;
// checked on the owner's recordings, the result is the same to within 6 Hz for
// any cut from 30 to 80 dB below the peak, which says the measurement is not
// resting on the choice. The absolute floor is only there so that digital
// silence, whose "loudest bin" is meaningless, returns nothing at all.
export function spectralCentroid(
  db: Float32Array,
  binHz: number,
  relativeDb = 60,
  // Below the default AnalyserNode floor on purpose: with minDecibels left at
  // its -100 default every bin of a short transient clamps to exactly -100, and
  // a guard set there would reject the very sounds this exists to describe. The
  // caller is expected to open the analyser's floor to match.
  silenceDb = -145,
): number | null {
  let peak = -Infinity
  for (let bin = 1; bin < db.length; bin++) {
    if (db[bin] > peak) peak = db[bin]
  }
  if (peak <= silenceDb) return null
  const floor = peak - relativeDb
  let weighted = 0
  let total = 0
  for (let bin = 1; bin < db.length; bin++) {
    if (db[bin] <= floor) continue
    const power = 10 ** (db[bin] / 10)
    weighted += power * bin * binHz
    total += power
  }
  if (total <= 0) return null
  return weighted / total
}

// A steady tone still wobbles by a few Hz frame to frame, and a readout that
// re-renders sixty times a second is unreadable. Holding the last good value
// through brief unvoiced moments is also what makes the number survive the gaps
// between words instead of blinking out on every consonant.
export class PitchTracker {
  private hz = 0
  private held = 0

  constructor(
    private readonly smoothing = 0.25,
    private readonly holdFrames = 20,
    private readonly minClarity = 0.75,
  ) {}

  update(reading: PitchReading | null): number | null {
    if (!reading || reading.clarity < this.minClarity) {
      if (this.held > 0) {
        this.held--
        return this.hz > 0 ? this.hz : null
      }
      this.hz = 0
      return null
    }
    this.held = this.holdFrames
    // An octave jump is nearly always the detector slipping, not the speaker, so
    // it restarts the average rather than being blended into it.
    const jumped = this.hz > 0 && (reading.hz > this.hz * 1.8 || reading.hz < this.hz / 1.8)
    this.hz = this.hz > 0 && !jumped
      ? this.hz + (reading.hz - this.hz) * this.smoothing
      : reading.hz
    return this.hz
  }

  reset(): void {
    this.hz = 0
    this.held = 0
  }
}

export interface ToneReading {
  hz: number
  // false means "this sound has no pitch, that number is where its energy sits" -
  // the caller shows the two differently, because 5 kHz from a click and 5 kHz
  // from a whistle are not the same claim.
  pitched: boolean
}

// One readout for both kinds of sound. Pitch wins when there is one; otherwise
// the centre of spectral mass stands in, which is what makes a click show a
// number at all.
export class ToneTracker {
  private readonly pitch = new PitchTracker()
  private broadband = 0
  private held = 0

  constructor(
    // A click peaks around -44 dBFS on the owner's microphone but lasts under
    // half a millisecond, so its energy over an 85 ms analysis window lands near
    // -67 dBFS. Gating on that average is what kept clicks off the readout; the
    // gate belongs on the peak. -72 dBFS: below the quietest click measured
    // (-51.5) with room to spare, above the noise floor of an ordinary capsule.
    private readonly minPeak = 0.00025,
    private readonly holdFrames = 8,
  ) {}

  update(
    samples: Float32Array,
    db: Float32Array,
    sampleRate: number,
    binHz: number,
  ): ToneReading | null {
    let peak = 0
    for (let index = 0; index < samples.length; index++) {
      const value = samples[index] < 0 ? -samples[index] : samples[index]
      if (value > peak) peak = value
    }
    const voiced = this.pitch.update(detectPitch(samples, sampleRate))
    if (voiced) {
      this.held = 0
      this.broadband = 0
      return { hz: voiced, pitched: true }
    }
    if (peak >= this.minPeak) {
      const centre = spectralCentroid(db, binHz)
      if (centre) {
        this.broadband = centre
        this.held = this.holdFrames
        return { hz: centre, pitched: false }
      }
    }
    if (this.held > 0) {
      this.held--
      return this.broadband > 0 ? { hz: this.broadband, pitched: false } : null
    }
    this.broadband = 0
    return null
  }

  reset(): void {
    this.pitch.reset()
    this.broadband = 0
    this.held = 0
  }
}
