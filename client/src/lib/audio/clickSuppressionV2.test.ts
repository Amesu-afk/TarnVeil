import { describe, expect, it } from 'vitest'
import { CLICK_V2_LOOKAHEAD_MS, ClickSuppressorV2 } from './clickSuppressionV2'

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
): { output: Float32Array; detections: number } {
  const suppressor = new ClickSuppressorV2(RATE)
  const output = new Float32Array(input.length)
  for (let offset = 0; offset < input.length; offset += 128) {
    const size = Math.min(128, input.length - offset)
    if (hintAt >= offset && hintAt < offset + size) suppressor.hintInputNoise(kind)
    suppressor.process(input.subarray(offset, offset + size), output.subarray(offset, offset + size))
  }
  return { output, detections: suppressor.detections }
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
