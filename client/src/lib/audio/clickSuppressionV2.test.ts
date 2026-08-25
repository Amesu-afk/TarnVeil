import { describe, expect, it } from 'vitest'
import {
  CLICK_V2_LOOKAHEAD_MS,
  ClickSuppressorV2,
  type ClickSuppressorV2Options,
} from './clickSuppressionV2'

const RATE = 48_000

function samples(seconds: number): number {
  return Math.round(seconds * RATE)
}

function voice(length: number): Float32Array {
  const result = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const t = i / RATE
    result[i] = 0.24 * Math.sin(2 * Math.PI * 185 * t)
      + 0.08 * Math.sin(2 * Math.PI * 930 * t)
      + 0.035 * Math.sin(2 * Math.PI * 3_200 * t)
  }
  return result
}

function noiseSource(seed = 1): () => number {
  let state = seed
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0
    return state / 2_147_483_648 - 1
  }
}

function run(
  input: Float32Array,
  hintAt = -1,
  kind: 'pointer' | 'keyboard' = 'pointer',
  options: ClickSuppressorV2Options = {},
): { output: Float32Array; detections: number; skippedDuringSpeech: number } {
  const suppressor = new ClickSuppressorV2(RATE, options)
  const output = new Float32Array(input.length)
  for (let offset = 0; offset < input.length; offset += 128) {
    const size = Math.min(128, input.length - offset)
    if (hintAt >= offset && hintAt < offset + size) suppressor.hintInputNoise(kind)
    suppressor.process(input.subarray(offset, offset + size), output.subarray(offset, offset + size))
  }
  return {
    output,
    detections: suppressor.detections,
    skippedDuringSpeech: suppressor.skippedDuringSpeech,
  }
}

// The same run, with the hints given as absolute positions so a test can put an
// event somewhere other than on top of the click it stands for.
function runHints(
  input: Float32Array,
  hints: number[],
  kind: 'pointer' | 'keyboard' = 'pointer',
): { output: Float32Array; detections: number } {
  const suppressor = new ClickSuppressorV2(RATE)
  const output = new Float32Array(input.length)
  for (let offset = 0; offset < input.length; offset += 128) {
    const size = Math.min(128, input.length - offset)
    for (const at of hints) {
      if (at >= offset && at < offset + size) suppressor.hintInputNoise(kind)
    }
    suppressor.process(input.subarray(offset, offset + size), output.subarray(offset, offset + size))
  }
  return { output, detections: suppressor.detections }
}

// The click the complaint is about: soft, brief, and sitting where sibilants do.
function quietMouseClick(at: number, length: number): Float32Array {
  const input = new Float32Array(length)
  const noise = noiseSource(71)
  for (let i = 0; i < samples(0.0004); i++) {
    const envelope = Math.exp(-i / samples(0.00012))
    input[at + i] = envelope * (
      0.012 * Math.sin((2 * Math.PI * 5_600 * i) / RATE) + 0.006 * noise()
    )
  }
  return input
}

function rms(input: Float32Array, from: number, to: number): number {
  let energy = 0
  for (let i = from; i < to; i++) energy += input[i] * input[i]
  return Math.sqrt(energy / Math.max(1, to - from))
}

function differenceRms(
  left: Float32Array,
  right: Float32Array,
  leftFrom: number,
  rightFrom: number,
  length: number,
): number {
  let energy = 0
  for (let i = 0; i < length; i++) {
    const difference = left[leftFrom + i] - right[rightFrom + i]
    energy += difference * difference
  }
  return Math.sqrt(energy / length)
}

function highBand(input: Float32Array): Float32Array {
  const result = new Float32Array(input.length)
  const state = new Float64Array(3)
  const coefficient = 1 - Math.exp((-2 * Math.PI * 2_800) / RATE)
  for (let i = 0; i < input.length; i++) {
    let low = input[i]
    for (let pole = 0; pole < state.length; pole++) {
      state[pole] += (low - state[pole]) * coefficient
      low = state[pole]
    }
    result[i] = input[i] - low
  }
  return result
}

describe('TarnVeil Click Suppressor v2', () => {
  const delay = samples(CLICK_V2_LOOKAHEAD_MS / 1_000)

  it('preserves clean speech sample-for-sample after lookahead', () => {
    const input = voice(samples(0.5))
    const { output, detections } = run(input)
    expect(detections).toBe(0)
    expect(differenceRms(output, input, delay + samples(0.1), samples(0.1), samples(0.3)))
      .toBeLessThan(1e-7)
  })

  it('does not attenuate speech from a UI hint without an acoustic click', () => {
    const input = voice(samples(0.5))
    const clean = run(input).output
    const hinted = run(input, samples(0.24), 'keyboard')
    expect(hinted.detections).toBe(0)
    expect(differenceRms(hinted.output, clean, 0, 0, input.length)).toBeLessThan(1e-7)
  })

  it('repairs a confirmed keyboard impact while keeping the following word', () => {
    const clean = voice(samples(0.6))
    const input = Float32Array.from(clean)
    const noise = noiseSource(17)
    const at = samples(0.3)
    for (let i = 0; i < samples(0.006); i++) {
      const envelope = Math.exp(-i / samples(0.0014))
      input[at + i] += envelope * (
        0.48 * noise() + 0.30 * Math.sin((2 * Math.PI * 720 * i) / RATE)
      )
    }

    const cleanOutput = run(clean).output
    const result = run(input, at, 'keyboard')
    const window = samples(0.009)
    const inputHigh = highBand(input)
    const cleanHigh = highBand(clean)
    const outputHigh = highBand(result.output)
    const cleanOutputHigh = highBand(cleanOutput)
    const inputDifference = differenceRms(inputHigh, cleanHigh, at, at, window)
    const outputDifference = differenceRms(outputHigh, cleanOutputHigh, at + delay, at + delay, window)
    expect(result.detections).toBeGreaterThanOrEqual(1)
    expect(outputDifference).toBeLessThan(inputDifference * 0.62)

    const tail = at + delay + samples(0.03)
    expect(rms(result.output, tail, tail + samples(0.12)) / rms(cleanOutput, tail, tail + samples(0.12)))
      .toBeGreaterThan(0.985)
  })

  it('repairs a quiet mouse click in a silent room that the acoustics reject', () => {
    // The click the owner hears: soft, brief and sitting where sibilants live, so
    // it never clears the crest and envelope bars. Before the trusted event was
    // allowed to stand on its own, nothing happened to it at all.
    const input = new Float32Array(samples(0.5))
    const noise = noiseSource(71)
    const at = samples(0.26)
    for (let i = 0; i < samples(0.0004); i++) {
      const envelope = Math.exp(-i / samples(0.00012))
      input[at + i] = envelope * (
        0.012 * Math.sin((2 * Math.PI * 5_600 * i) / RATE) + 0.006 * noise()
      )
    }

    const unhinted = run(input)
    const hinted = run(input, at, 'pointer')
    expect(unhinted.detections).toBe(0)
    expect(hinted.detections).toBeGreaterThanOrEqual(1)

    const window = samples(0.004)
    expect(rms(hinted.output, at + delay, at + delay + window))
      .toBeLessThan(rms(unhinted.output, at + delay, at + delay + window) * 0.5)
  })

  it('repairs a loud mouse click held against the capsule', () => {
    // The case the owner actually tested: the mouse at the microphone with the
    // monitoring turned up. A click this size carries enough low band to move the
    // speech envelope past its threshold inside its own half-millisecond, so a
    // silence test read at the moment of the impact sees "speech" and refuses -
    // the louder the click, the more certainly it is let through.
    const input = new Float32Array(samples(0.5))
    const noise = noiseSource(97)
    const at = samples(0.26)
    for (let i = 0; i < samples(0.0006); i++) {
      const envelope = Math.exp(-i / samples(0.00015))
      input[at + i] = envelope * (
        0.55 * Math.sin((2 * Math.PI * 5_600 * i) / RATE) + 0.35 * noise()
      )
    }

    const hinted = run(input, at, 'pointer')
    expect(hinted.detections).toBeGreaterThanOrEqual(1)

    const window = samples(0.004)
    const before = rms(input, at, at + window)
    expect(rms(hinted.output, at + delay, at + delay + window)).toBeLessThan(before * 0.25)
  })

  it('costs nothing when a trusted event lands on silence with no click', () => {
    // The event fires whether or not the microphone heard anything, so the repair
    // must be harmless when it lands on nothing. It is, because it only scales
    // what is there.
    const input = new Float32Array(samples(0.4))
    const noise = noiseSource(83)
    for (let i = 0; i < input.length; i++) input[i] = 0.0004 * noise()

    const clean = run(input).output
    const hinted = run(input, samples(0.2), 'pointer')
    expect(rms(hinted.output, 0, input.length))
      .toBeLessThanOrEqual(rms(clean, 0, input.length) * 1.0001)
  })

  it('repairs a trusted click whether the event runs ahead of the sound or behind it', () => {
    // The event and the click do not arrive together. The capture buffer holds
    // the audio back while the message crosses to the worklet, so the event
    // normally runs ahead - by however much the machine's audio path happens to
    // cost. A stalled main thread sends it the other way. Before the pre-roll was
    // widened this passed at zero and at one millisecond late and returned
    // exactly 0.0 dB at two: worth a test, because nothing else here would notice.
    const at = samples(0.26)
    const input = quietMouseClick(at, samples(0.5))
    const untouched = rms(run(input).output, at + delay, at + delay + samples(0.004))
    for (const offsetMs of [-25, -12, -4, 0, 4, 6]) {
      const hintAt = at + Math.round((offsetMs / 1_000) * RATE)
      const { output } = runHints(input, [hintAt])
      expect(rms(output, at + delay, at + delay + samples(0.004)))
        .toBeLessThan(untouched * 0.5)
    }
  })

  it('learns how far events run ahead of the sound and places the next repair there', () => {
    // Forty-five milliseconds is outside anything a fixed window can cover: the
    // repair reaches about thirty ahead of where it fires, so a trusted event
    // fired on arrival would close before the click and take nothing off it. The
    // loud clicks are the lesson - the microphone can place those by itself, and
    // the distance it finds is the same distance the quiet one needs.
    const lead = samples(0.045)
    const length = samples(1.4)
    const input = new Float32Array(length)
    const noise = noiseSource(63)
    for (let i = 0; i < length; i++) input[i] = 0.0006 * noise()
    const loud = [samples(0.15), samples(0.35), samples(0.55), samples(0.75)]
    for (const position of loud) {
      const source = noiseSource(position)
      for (let i = 0; i < samples(0.0006); i++) {
        const envelope = Math.exp(-i / samples(0.00015))
        input[position + i] += envelope * (
          0.55 * Math.sin((2 * Math.PI * 5_600 * i) / RATE) + 0.35 * source()
        )
      }
    }
    const quiet = samples(1.1)
    const faint = noiseSource(71)
    for (let i = 0; i < samples(0.0004); i++) {
      const envelope = Math.exp(-i / samples(0.00012))
      input[quiet + i] += envelope * (
        0.012 * Math.sin((2 * Math.PI * 5_600 * i) / RATE) + 0.006 * faint()
      )
    }

    const window = samples(0.004)
    const taught = runHints(input, [...loud.map((at) => at - lead), quiet - lead])
    const untaught = runHints(input, [quiet - lead])
    const measure = (output: Float32Array) => rms(output, quiet + delay, quiet + delay + window)

    // Without the lesson the repair lands forty-five milliseconds early and the
    // click passes; with it, the same event at the same instant catches it.
    expect(measure(taught.output)).toBeLessThan(measure(untaught.output) * 0.5)
  })

  it('removes the resonant keyboard tail while speech is absent', () => {
    const input = new Float32Array(samples(0.55))
    const noise = noiseSource(41)
    const at = samples(0.28)
    for (let i = 0; i < samples(0.080); i++) {
      const envelope = Math.exp(-i / samples(0.021))
      input[at + i] = envelope * (
        0.30 * Math.sin((2 * Math.PI * 3_600 * i) / RATE) + 0.15 * noise()
      )
    }

    const result = run(input, at, 'keyboard')
    const window = samples(0.080)
    expect(result.detections).toBeGreaterThanOrEqual(1)
    expect(rms(result.output, at + delay, at + delay + window))
      .toBeLessThan(rms(input, at, at + window) * 0.28)
  })

  it('releases a silent keyboard tail when speech starts', () => {
    const length = samples(0.65)
    const clean = new Float32Array(length)
    const input = new Float32Array(length)
    const noise = noiseSource(53)
    const clickAt = samples(0.24)
    const speechAt = samples(0.285)
    const spoken = voice(length - speechAt)
    clean.set(spoken, speechAt)
    input.set(clean)
    for (let i = 0; i < samples(0.080); i++) {
      const envelope = Math.exp(-i / samples(0.021))
      input[clickAt + i] += envelope * (0.28 * Math.sin((2 * Math.PI * 3_600 * i) / RATE) + 0.12 * noise())
    }

    const cleanOutput = run(clean).output
    const result = run(input, clickAt, 'keyboard')
    expect(result.detections).toBeGreaterThanOrEqual(1)
    const compareAt = speechAt + delay + samples(0.012)
    expect(rms(result.output, compareAt, compareAt + samples(0.12)) / rms(cleanOutput, compareAt, compareAt + samples(0.12)))
      .toBeGreaterThan(0.92)
  })

  it('detects an unhinted sharp mouse click over speech', () => {
    const clean = voice(samples(0.5))
    const input = Float32Array.from(clean)
    const noise = noiseSource(29)
    const at = samples(0.28)
    for (let i = 0; i < samples(0.003); i++) {
      input[at + i] += 0.72 * Math.exp(-i / samples(0.0007)) * noise()
    }
    const cleanOutput = run(clean).output
    const result = run(input)
    const window = samples(0.007)
    expect(result.detections).toBeGreaterThanOrEqual(1)
    const outputHigh = highBand(result.output)
    const cleanOutputHigh = highBand(cleanOutput)
    const inputHigh = highBand(input)
    const cleanHigh = highBand(clean)
    expect(differenceRms(outputHigh, cleanOutputHigh, at + delay, at + delay, window))
      .toBeLessThan(differenceRms(inputHigh, cleanHigh, at, at, window) * 0.50)
  })

  it('can consume a confirmed click under speech without repairing the voice', () => {
    const clean = voice(samples(0.5))
    const input = Float32Array.from(clean)
    const noise = noiseSource(29)
    const at = samples(0.28)
    for (let i = 0; i < samples(0.003); i++) {
      input[at + i] += 0.72 * Math.exp(-i / samples(0.0007)) * noise()
    }

    const result = run(input, -1, 'pointer', { mode: 'quiet-only' })
    expect(result.detections).toBe(0)
    expect(result.skippedDuringSpeech).toBeGreaterThanOrEqual(1)
    expect(differenceRms(result.output, input, delay, 0, input.length - delay))
      .toBeLessThan(1e-7)
  })

  it('protects quiet conversational speech below the full-mode speech threshold', () => {
    const clean = voice(samples(0.5))
    const input = Float32Array.from(clean, (value) => value * 0.02)
    const noise = noiseSource(41)
    const at = samples(0.28)
    for (let i = 0; i < samples(0.003); i++) {
      input[at + i] += 0.18 * Math.exp(-i / samples(0.0007)) * noise()
    }

    const full = run(input)
    const quiet = run(input, -1, 'pointer', { mode: 'quiet-only' })
    expect(full.detections).toBeGreaterThanOrEqual(1)
    expect(quiet.detections).toBe(0)
    expect(quiet.skippedDuringSpeech).toBeGreaterThanOrEqual(1)
  })

  it('keeps trusted repairs in pauses in quiet-only mode', () => {
    const length = samples(0.5)
    const at = samples(0.26)
    const input = quietMouseClick(at, length)
    const result = run(input, at, 'pointer', { mode: 'quiet-only' })

    expect(result.detections).toBeGreaterThanOrEqual(1)
    expect(result.skippedDuringSpeech).toBe(0)
    const window = samples(0.004)
    expect(rms(result.output, at + delay, at + delay + window))
      .toBeLessThan(rms(input, at, at + window) * 0.16)
  })

  it('keeps catching keystrokes while someone types steadily', () => {
    // Measured on a real recording, the reference used to be a peak follower:
    // typing dragged it upwards until nothing could clear it, and 94 % of the
    // keystrokes were rejected by that single comparison. A single-click test
    // cannot see this, so the train has to be dense - twenty a second, which is
    // ordinary typing - and the later keys matter more than the first.
    const length = samples(1.2)
    const clean = voice(length)
    const input = Float32Array.from(clean)
    const noise = noiseSource(29)
    const spacing = samples(0.05)
    const strikes: number[] = []
    for (let at = samples(0.15); at + samples(0.01) < length; at += spacing) {
      strikes.push(at)
      // The same impact shape the single-strike test above uses, so this asks
      // only one question: does a strike that is caught on its own survive
      // being repeated?
      for (let i = 0; i < samples(0.006); i++) {
        const envelope = Math.exp(-i / samples(0.0014))
        input[at + i] += envelope * (
          0.48 * noise() + 0.30 * Math.sin((2 * Math.PI * 720 * i) / RATE)
        )
      }
    }

    const result = run(input)
    expect(strikes.length).toBeGreaterThan(15)
    // Four is not a proud number, but the peak follower caught exactly zero on
    // this signal: every strike after the first raised the bar the next one had
    // to clear. Anything above zero here is the property being guarded.
    expect(result.detections).toBeGreaterThanOrEqual(4)

    // And it must be repairing, not just counting: at least one strike from the
    // late part of the train, where the old reference had climbed highest, has
    // to come out measurably quieter.
    const late = strikes.filter((at) => at > samples(0.7))
    const window = samples(0.008)
    const inputHigh = highBand(input)
    const cleanHigh = highBand(clean)
    const outputHigh = highBand(result.output)
    const cleanOutputHigh = highBand(run(clean).output)
    let repaired = 0
    for (const at of late) {
      const before = differenceRms(inputHigh, cleanHigh, at, at, window)
      const after = differenceRms(outputHigh, cleanOutputHigh, at + delay, at + delay, window)
      if (after < before * 0.5) repaired++
    }
    expect(repaired).toBeGreaterThanOrEqual(1)
  })

  it('does not mistake periodic glottal speech pulses for clicks', () => {
    const length = samples(0.6)
    const input = new Float32Array(length)
    const period = samples(0.008)
    for (let i = 0; i < length; i++) {
      const phase = i % period
      const pulse = Math.exp(-phase / samples(0.0008))
      input[i] = 0.38 * pulse * Math.sin((2 * Math.PI * 2_600 * i) / RATE)
        + 0.24 * Math.sin((2 * Math.PI * 180 * i) / RATE)
    }
    const result = run(input)
    expect(result.detections).toBeLessThanOrEqual(1)
  })
})
