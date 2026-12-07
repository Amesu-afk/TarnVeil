import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TRANSIENT_VETO_PROFILE, labelShortSpeechBursts, vetoTransientSpeechBursts,
} from './transient-veto.mjs'
import { applyGate } from './pause-gate-ab.mjs'

const burst = (frames, transient = .9) => Array.from({ length: frames }, () => [.9, transient, .1])

test('predeclared profile is conservative and fixed', () => {
  assert.deepEqual(TRANSIENT_VETO_PROFILE, {
    speechThreshold: .1, transientThreshold: .8, minFrames: 3, maxFrames: 6, confirmation: 'run-end',
  })
})

test('two-frame speech/transient burst is not vetoed', () => {
  const result = vetoTransientSpeechBursts(burst(2))
  assert.deepEqual(result.vetoMask, [false, false])
  assert.deepEqual(result.probabilities, [.9, .9])
  assert.equal(result.stats.shortBursts, 0)
})

test('confirmed three-frame burst is vetoed in full', () => {
  const result = vetoTransientSpeechBursts(burst(3))
  assert.deepEqual(result.vetoMask, [true, true, true])
  assert.deepEqual(result.probabilities, [0, 0, 0])
  assert.equal(result.stats.shortBursts, 1)
  assert.equal(result.stats.vetoedShortBursts, 1)
  assert.equal(result.causality.lookaheadMs, 30)
})

test('confirmed six-frame burst is vetoed in full', () => {
  const result = vetoTransientSpeechBursts(burst(6))
  assert.deepEqual(result.vetoMask, Array(6).fill(true))
  assert.equal(result.stats.vetoedMs, 60)
  assert.equal(result.causality.additionalLatencyMs, 60)
  assert.equal(result.causality.exceedsExistingGateReserveMs, 11)
})

test('seven-frame speech run is preserved byte-for-byte', () => {
  const frames = burst(7)
  const result = vetoTransientSpeechBursts(frames)
  assert.deepEqual(result.vetoMask, Array(7).fill(false))
  assert.deepEqual(result.probabilities, frames.map(frame => frame[0]))
  assert.equal(result.stats.shortBursts, 0)
})

test('low transient or interrupted support fails open', () => {
  assert.deepEqual(vetoTransientSpeechBursts(burst(6, .79)).vetoMask, Array(6).fill(false))
  const interrupted = [...burst(3), [.9, .2, .1]]
  assert.deepEqual(vetoTransientSpeechBursts(interrupted).vetoMask, Array(4).fill(false))
})

test('offline boundary confirmation is explicitly non-causal', () => {
  const prefix = vetoTransientSpeechBursts(burst(3))
  const extended = vetoTransientSpeechBursts([...burst(3), [.9, .2, .1]])
  assert.deepEqual(prefix.vetoMask, [true, true, true])
  assert.deepEqual(extended.vetoMask, [false, false, false, false])
  assert.equal(prefix.causality.causal, false)
  assert.equal(prefix.causality.prefixInvariant, false)
  assert.equal(prefix.causality.retroactivelyRewrittenFrames, 3)
})

test('invalid probabilities fail instead of silently vetoing', () => {
  assert.throws(() => vetoTransientSpeechBursts([[.9, NaN]]), /finite/)
  assert.throws(() => vetoTransientSpeechBursts([[1.1, .9]]), /\[0, 1\]/)
})

test('short-burst annotation marks all frames but is not used for decisions', () => {
  const frames = [...burst(2), [.05, .1, .1], ...burst(4), [.05, .1, .1], ...burst(7)]
  assert.deepEqual(labelShortSpeechBursts(frames), [
    false, false, false,
    true, true, true, true, false,
    false, false, false, false, false, false, false,
  ])
})

test('long clean speech keeps the same classifier-only pause-gate output', async () => {
  const frames = burst(7)
  const original = frames.map(frame => frame[0])
  const vetoed = vetoTransientSpeechBursts(frames).probabilities
  const input = new Float32Array(7 * 480).fill(.2)
  const noVadSpeech = new Array(20).fill(false)
  const base = await applyGate(input, original, noVadSpeech, null)
  const candidate = await applyGate(input, vetoed, noVadSpeech, null)
  assert.deepEqual(candidate.output, base.output)
})

test('short click burst cannot open the four-frame protection window', async () => {
  const frames = burst(3)
  const original = [...frames.map(frame => frame[0]), 0, 0]
  const vetoed = [...vetoTransientSpeechBursts(frames).probabilities, 0, 0]
  const input = new Float32Array(3 * 480).fill(.2)
  const noVadSpeech = new Array(10).fill(false)
  const base = await applyGate(input, original, noVadSpeech, null)
  const candidate = await applyGate(input, vetoed, noVadSpeech, null)
  assert.deepEqual(candidate.output, base.output)
  assert.ok(candidate.stats.attenuatedSamples > 0)
})

test('oracle VAD preserves a clean short transient/plosive-like burst', async () => {
  const frames = burst(3)
  const original = [...frames.map(frame => frame[0]), 0, 0]
  const vetoed = [...vetoTransientSpeechBursts(frames).probabilities, 0, 0]
  const input = new Float32Array(3 * 480).fill(.2)
  const vadSpeech = new Array(10).fill(true)
  const base = await applyGate(input, original, vadSpeech, null)
  const candidate = await applyGate(input, vetoed, vadSpeech, null)
  assert.deepEqual(candidate.output, base.output)
})
