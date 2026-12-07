import test from 'node:test'
import assert from 'node:assert/strict'
import { TRANSIENT_VETO_V2_PROFILE, vetoTransientSpeechBurstsV2 } from './transient-veto-v2.mjs'
import { applyGate } from './pause-gate-ab.mjs'

const burst = (frames, transient = .9) => Array.from({ length: frames }, () => [.9, transient, .1])

test('v2 profile is predeclared and causal', () => {
  assert.deepEqual(TRANSIENT_VETO_V2_PROFILE, {
    speechThreshold: .1, transientThreshold: .8, decisionFrame: 3,
    hintLeadSamples: 0, hintTailSamples: 2400, vetoedFramesPerRun: 1,
  })
})

test('qualifying run without a trusted hint fails open', () => {
  const result = vetoTransientSpeechBurstsV2(burst(6))
  assert.deepEqual(result.vetoMask, Array(6).fill(false))
  assert.equal(result.stats.eligibleRuns, 1)
  assert.equal(result.stats.missedEligibleRuns, 1)
})

test('overlapping trusted hint vetoes only the third frame', () => {
  const result = vetoTransientSpeechBurstsV2(burst(6), [{ at: 0, kind: 'pointer' }])
  assert.deepEqual(result.vetoMask, [false, false, true, false, false, false])
  assert.deepEqual(result.probabilities, [.9, .9, 0, .9, .9, .9])
  assert.equal(result.stats.vetoedRuns, 1)
  assert.equal(result.decisions[0].decisionThroughSample, 1440)
})

test('future hint cannot affect the third-frame decision', () => {
  const result = vetoTransientSpeechBurstsV2(burst(3), [{ at: 1440, kind: 'keyboard' }])
  assert.deepEqual(result.vetoMask, [false, false, false])
})

test('hint starting inside the current hop is causal and may overlap', () => {
  const result = vetoTransientSpeechBurstsV2(burst(3), [{ at: 1000, kind: 'pointer' }])
  assert.deepEqual(result.vetoMask, [false, false, true])
})

test('all three frames must meet the transient threshold', () => {
  const frames = [[.9, .9, .1], [.9, .79, .1], [.9, .9, .1]]
  const result = vetoTransientSpeechBurstsV2(frames, [{ at: 0 }])
  assert.deepEqual(result.vetoMask, [false, false, false])
  assert.equal(result.stats.eligibleRuns, 0)
})

test('two-frame run is never vetoed', () => {
  const result = vetoTransientSpeechBurstsV2(burst(2), [{ at: 0 }])
  assert.deepEqual(result.vetoMask, [false, false])
  assert.equal(result.stats.eligibleRuns, 0)
})

test('decisions are prefix-invariant with zero lookahead and zero rewrite', () => {
  const frames = [...burst(2), [.05, .1, .1], ...burst(6), ...burst(3, .4)]
  const hints = [{ at: 2 * 480 }, { at: 8 * 480 }]
  const full = vetoTransientSpeechBurstsV2(frames, hints)
  for (let end = 0; end <= frames.length; end++) {
    const prefix = vetoTransientSpeechBurstsV2(frames.slice(0, end), hints)
    assert.deepEqual(prefix.probabilities, full.probabilities.slice(0, end))
    assert.deepEqual(prefix.vetoMask, full.vetoMask.slice(0, end))
  }
  assert.equal(full.causality.causal, true)
  assert.equal(full.causality.prefixInvariant, true)
  assert.equal(full.causality.additionalLatencyMs, 0)
  assert.equal(full.causality.retroactivelyRewrittenFrames, 0)
})

test('invalid probabilities and negative hints fail closed', () => {
  assert.throws(() => vetoTransientSpeechBurstsV2([[.9, NaN]], []), /finite/)
  assert.throws(() => vetoTransientSpeechBurstsV2(burst(3), [{ at: -1 }]), /non-negative/)
})

test('hinted short click burst cannot open the four-frame gate', async () => {
  const frames = burst(3)
  const original = [...frames.map(frame => frame[0]), 0, 0]
  const vetoed = [...vetoTransientSpeechBurstsV2(frames, [{ at: 0 }]).probabilities, 0, 0]
  const input = new Float32Array(3 * 480).fill(.2)
  const noVadSpeech = new Array(10).fill(false)
  const base = await applyGate(input, original, noVadSpeech, null)
  const candidate = await applyGate(input, vetoed, noVadSpeech, null)
  assert.deepEqual(candidate.output, base.output)
  assert.ok(candidate.stats.attenuatedSamples > 0)
})

test('oracle VAD preserves clean short speech under a false trusted marker', async () => {
  const frames = burst(3)
  const original = [...frames.map(frame => frame[0]), 0, 0]
  const vetoed = [...vetoTransientSpeechBurstsV2(frames, [{ at: 0 }]).probabilities, 0, 0]
  const input = new Float32Array(3 * 480).fill(.2)
  const vadSpeech = new Array(10).fill(true)
  const base = await applyGate(input, original, vadSpeech, null)
  const candidate = await applyGate(input, vetoed, vadSpeech, null)
  assert.deepEqual(candidate.output, base.output)
})
