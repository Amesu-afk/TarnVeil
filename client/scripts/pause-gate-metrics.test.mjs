import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clickEventMetrics, evaluateConservativeGate, speechWindowMetrics, vetoDecisionMetrics,
} from './pause-gate-metrics.mjs'

const labels = overrides => {
  const length = overrides.speech?.length ?? 1
  return {
    speech: Array(length).fill(false), click: Array(length).fill(false), pause: Array(length).fill(false),
    cleanTransientProxy: Array(length).fill(false), speechHeadBurst3to6: Array(length).fill(false), ...overrides,
  }
}

test('speech-window energy regression is counted with the predeclared tolerance', () => {
  const reference = new Float32Array(480).fill(1)
  const baseline = new Float32Array(480).fill(1)
  const candidate = new Float32Array(480).fill(.5)
  const result = speechWindowMetrics(reference, baseline, candidate, [true])
  assert.equal(result.windows, 1)
  assert.equal(result.regressions, 1)
  assert.equal(result.regressionRate, 1)
  assert.ok(Math.abs(result.worstDeltaDb + 6.02) < .01)
})

test('unchanged speech window is not a regression', () => {
  const audio = new Float32Array(480).fill(.2)
  const result = speechWindowMetrics(audio, audio, audio, [true])
  assert.equal(result.regressions, 0)
  assert.equal(result.changedSamples, 0)
  assert.equal(result.worstDeltaDb, 0)
})

test('false vetoes and click-burst recall use evaluation-only labels', () => {
  const veto = { vetoMask: [false, false, true, true] }
  const result = vetoDecisionMetrics(veto, labels({
    speech: [false, false, true, true],
    click: [false, false, true, true],
    cleanTransientProxy: [false, false, true, false],
    speechHeadBurst3to6: [true, true, true, true],
  }), { noClick: false, cleanControl: true })
  assert.equal(result.vetoedFrames, 2)
  assert.equal(result.falseVetoFrames, 2)
  assert.equal(result.falseVetoRate, 1)
  assert.equal(result.falseVetoBursts, 1)
  assert.equal(result.plosiveProxyFalseVetoFrames, 1)
  assert.equal(result.candidateClickBursts, 1)
  assert.equal(result.vetoedClickBursts, 1)
  assert.equal(result.clickBurstVetoRecall, 1)
})

test('trusted hint-only veto is not counted as click recall', () => {
  const result = vetoDecisionMetrics({ vetoMask: [true] }, labels({
    speech: [true], hint: [true], click: [false],
  }), { noClick: true, cleanControl: false })
  assert.equal(result.hintVetoFrames, 1)
  assert.equal(result.hintOnlyVetoFrames, 1)
  assert.equal(result.clickVetoFrames, 0)
  assert.equal(result.candidateClickBursts, 0)
  assert.equal(result.clickBurstVetoRecall, null)
})

test('positive click improvement means the veto residual is quieter', () => {
  const clean = new Float32Array(480)
  const qa = new Float32Array(480).fill(1)
  const veto = new Float32Array(480).fill(.1)
  const result = clickEventMetrics(clean, qa, veto, [{ at: 0 }], 480)
  assert.equal(result.count, 1)
  assert.ok(Math.abs(result.medianResidualImprovementDb - 20) < .01)
})

test('conservative gate passes only when every speech/control/efficacy check passes', () => {
  const comparison = {
    speechWindows: { regressionRate: 0, worstDeltaDb: 0 },
    decisions: { noClickFalseVetoRate: 0, cleanFalseVetoRate: 0, clickBurstVetoRecall: 1 },
    click: { medianResidualImprovementDb: 2 },
    pause: { medianOutputImprovementDb: 3 },
  }
  const causality = { causal: true, additionalLatencyMs: 0 }
  const pass = evaluateConservativeGate(comparison, causality, true)
  assert.equal(pass.passed, true)
  assert.deepEqual(pass.failed, [])

  const fail = evaluateConservativeGate({
    ...comparison,
    decisions: { ...comparison.decisions, noClickFalseVetoRate: .02 },
  }, causality, true)
  assert.equal(fail.passed, false)
  assert.ok(fail.failed.includes('noClickFalseVetoRate'))
})

test('missing controls or click evidence cannot produce a conservative pass', () => {
  const result = evaluateConservativeGate({
    speechWindows: { regressionRate: 0, worstDeltaDb: 0 },
    decisions: { noClickFalseVetoRate: null, cleanFalseVetoRate: null, clickBurstVetoRecall: null },
    click: { medianResidualImprovementDb: null },
    pause: { medianOutputImprovementDb: 3 },
  }, { causal: true, additionalLatencyMs: 0 }, true)
  assert.equal(result.passed, false)
  assert.ok(result.failed.includes('cleanFalseVetoRate'))
  assert.ok(result.failed.includes('clickBurstVetoRecall'))
})
