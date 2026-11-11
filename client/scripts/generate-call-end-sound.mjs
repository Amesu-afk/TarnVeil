// Original synthesized UI cues. No recordings or third-party sound assets.
// Run with a variant name to install it, or --previews-only to audition all cues.
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const sampleRate = 48_000
const tau = 2 * Math.PI
const variants = ['soft', 'air', 'wood', 'glass', 'latch', 'sweep', 'digital', 'chord', 'disconnect', 'channel-close']
const selected = process.argv[2] === '--previews-only' ? null : process.argv[2] ?? 'digital'
if (selected !== null && !variants.includes(selected)) throw new Error(`Choose ${variants.join(', ')} or --previews-only`)

function noiseSource(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    return (seed >>> 0) / 0x80000000 - 1
  }
}

function lowpass(cutoff) {
  const amount = 1 - Math.exp(-tau * cutoff / sampleRate)
  let previous = 0
  return value => (previous += amount * (value - previous))
}

function attack(t, seconds) {
  return Math.sin(Math.min(1, t / seconds) * Math.PI / 2) ** 2
}

function boundedEnvelope(t, duration, attackSeconds = 0.005, releaseSeconds = 0.012) {
  if (t < 0 || t >= duration) return 0
  return attack(t, attackSeconds) * attack(duration - t, releaseSeconds)
}

function synthesize(kind) {
  const duration = {
    soft: 0.3, air: 0.34, wood: 0.24, glass: 0.5, latch: 0.26,
    sweep: 0.36, digital: 0.32, chord: 0.52, disconnect: 0.4, 'channel-close': 0.34,
  }[kind]
  const samples = new Float64Array(Math.round(duration * sampleRate))
  const noise = noiseSource(0x7461726e)
  const soften = lowpass(kind === 'air' ? 4200 : 2800)
  const body = lowpass(kind === 'air' ? 800 : 420)
  let sweepLow = 0
  let sweepBody = 0
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate
    const rawNoise = noise()
    const grain = soften(rawNoise)
    const band = grain - body(grain)
    if (kind === 'air') {
      // One soft brush falling away; the tonal core stays below the airy texture.
      const phase = tau * (250 * t + 900 * 0.055 * (1 - Math.exp(-t / 0.055)))
      const envelope = attack(t, 0.018) * Math.exp(-t / 0.055)
      samples[i] = envelope * (0.55 * Math.sin(phase) + 0.9 * band)
    } else if (kind === 'wood') {
      // A dry wooden latch: inharmonic resonances, no sustained note.
      const envelope = attack(t, 0.002)
      samples[i] = envelope * (
        0.65 * Math.sin(tau * 460 * t) * Math.exp(-t / 0.025)
        + 0.25 * Math.sin(tau * 1037 * t) * Math.exp(-t / 0.011)
        + 0.13 * Math.sin(tau * 1783 * t) * Math.exp(-t / 0.006)
        + 0.2 * band * Math.exp(-t / 0.008)
      )
    } else if (kind === 'glass') {
      // A small frosted-glass tap; higher resonances die before the warm body.
      samples[i] = attack(t, 0.003) * (
        0.7 * Math.sin(tau * 784 * t) * Math.exp(-t / 0.075)
        + 0.3 * Math.sin(tau * 1183 * t) * Math.exp(-t / 0.048)
        + 0.12 * Math.sin(tau * 2099 * t) * Math.exp(-t / 0.022)
        + 0.04 * band * Math.exp(-t / 0.008)
      )
    } else if (kind === 'latch') {
      // A light touch followed by a lower latch closing, with no bell-like tail.
      samples[i] = attack(t, 0.0015) * Math.exp(-t / 0.009)
        * (0.28 * band + 0.12 * Math.sin(tau * 1730 * t))
      const u = t - 0.052
      if (u >= 0) samples[i] += attack(u, 0.002) * (
        0.8 * band * Math.exp(-u / 0.014)
        + 0.55 * Math.sin(tau * 330 * u) * Math.exp(-u / 0.023)
        + 0.18 * Math.sin(tau * 917 * u) * Math.exp(-u / 0.012)
      )
    } else if (kind === 'sweep') {
      // A closing air gesture: its noise band narrows continuously as it fades.
      const cutoff = 380 + 4800 * Math.exp(-t / 0.065)
      sweepLow += (1 - Math.exp(-tau * cutoff / sampleRate)) * (rawNoise - sweepLow)
      sweepBody += (1 - Math.exp(-tau * 240 / sampleRate)) * (sweepLow - sweepBody)
      const envelope = attack(t, 0.032) * Math.exp(-t / 0.05)
      samples[i] = envelope * (sweepLow - sweepBody)
        + 0.045 * attack(t, 0.012) * Math.sin(tau * 170 * t) * Math.exp(-t / 0.03)
    } else if (kind === 'digital') {
      // A compact FM chirp followed by a quieter low dot, closer to a digital UI.
      const phase = tau * (330 * t + 440 * 0.04 * (1 - Math.exp(-t / 0.04)))
      samples[i] = attack(t, 0.004) * Math.exp(-t / 0.032)
        * Math.sin(phase + 1.2 * Math.exp(-t / 0.016) * Math.sin(phase * 1.5))
      const u = t - 0.082
      if (u >= 0) samples[i] += 0.44 * attack(u, 0.004) * Math.exp(-u / 0.028)
        * (Math.sin(tau * 294 * u) + 0.08 * Math.sin(tau * 588 * u))
    } else if (kind === 'chord') {
      // A single muted consonant chord; the upper voices fade before the root.
      samples[i] = attack(t, 0.012) * (
        0.6 * Math.sin(tau * 261.63 * t) * Math.exp(-t / 0.075)
        + 0.32 * Math.sin(tau * 329.63 * t) * Math.exp(-t / 0.055)
        + 0.24 * Math.sin(tau * 392 * t) * Math.exp(-t / 0.045)
      )
    } else if (kind === 'disconnect') {
      // A clear closing gesture: an octave down, a lower landing, then a dry latch.
      // A short pause separates the two syllables; no repeating busy-tone pattern.
      for (const note of [
        { start: 0.008, length: 0.092, frequency: 659.25, gain: 0.78 },
        { start: 0.125, length: 0.155, frequency: 329.63, gain: 1 },
      ]) {
        const u = t - note.start
        const envelope = boundedEnvelope(u, note.length, 0.006, 0.016)
        if (!envelope) continue
        const phase = tau * note.frequency * u
        samples[i] += note.gain * envelope * (1 - 0.25 * u / note.length)
          * (Math.sin(phase) + 0.18 * Math.sin(2 * phase) + 0.045 * Math.sin(3 * phase))
      }
      const u = t - 0.295
      if (u >= 0) samples[i] += boundedEnvelope(u, 0.029, 0.0015, 0.01)
        * (0.17 * band * Math.exp(-u / 0.009) + 0.12 * Math.sin(tau * 205 * u) * Math.exp(-u / 0.012))
    } else if (kind === 'channel-close') {
      // A brief carrier shutting down: falling, narrowing and stopping at a soft click.
      const phase = tau * (180 * t + 740 * 0.065 * (1 - Math.exp(-t / 0.065)))
      const envelope = boundedEnvelope(t - 0.008, 0.18, 0.008, 0.018)
      const carrier = Math.sin(phase + 0.5 * Math.exp(-t / 0.05) * Math.sin(phase * 1.5))
      const cutoff = 500 + 2800 * Math.exp(-t / 0.045)
      sweepLow += (1 - Math.exp(-tau * cutoff / sampleRate)) * (rawNoise - sweepLow)
      samples[i] = envelope * (0.8 * carrier + 0.22 * sweepLow) * (1 - 0.45 * t / 0.2)
      const u = t - 0.2
      if (u >= 0) samples[i] += boundedEnvelope(u, 0.035, 0.002, 0.012)
        * Math.exp(-u / 0.014) * (0.25 * band + 0.32 * Math.sin(tau * 240 * u))
    } else {
      // A rounded, tactile closure: a single curved pitch drop with a short tail.
      const phase = tau * (205 * t + 360 * 0.032 * (1 - Math.exp(-t / 0.032)))
      const envelope = attack(t, 0.004) * Math.exp(-t / 0.044)
      samples[i] = envelope * (Math.sin(phase) + 0.1 * Math.sin(2 * phase))
        + attack(t, 0.002) * Math.exp(-t / 0.012) * (0.09 * Math.sin(tau * 1230 * t) + 0.12 * band)
    }
    // Smooth the final tail to exact silence, with no truncation click.
    samples[i] *= Math.sin(Math.min(1, (duration - t) / 0.04) * Math.PI / 2) ** 2
  }
  // Remove DC without altering the attack; all previews share a peak level.
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    samples[i] -= mean
    samples[i] *= attack(i / sampleRate, 0.001) * attack((samples.length - 1 - i) / sampleRate, 0.008)
    peak = Math.max(peak, Math.abs(samples[i]))
  }
  return Float64Array.from(samples, value => value * 0.42 / peak)
}

function wav(samples, volume = 1) {
  const buffer = Buffer.alloc(44 + samples.length * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) buffer.writeInt16LE(Math.round(samples[i] * volume * 32767), 44 + i * 2)
  return buffer
}

const previews = resolve(root, 'output/playwright/call-exit/sound-design')
await mkdir(previews, { recursive: true })
for (const [index, kind] of variants.entries()) {
  const samples = synthesize(kind)
  // Preview at the actual in-app volume (sounds.ts uses 0.55).
  await writeFile(resolve(previews, `${index + 1}-${kind}.wav`), wav(samples, 0.55))
  if (kind === selected) {
    const asset = resolve(root, 'client/src/assets/sounds/call-end.wav')
    await mkdir(dirname(asset), { recursive: true })
    await writeFile(asset, wav(samples))
  }
  console.log(`${index + 1}-${kind}: ${samples.length / sampleRate}s`)
}
