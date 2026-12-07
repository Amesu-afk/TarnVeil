import test from 'node:test'
import assert from 'node:assert/strict'
import { db, median, peak, percentile, ratioDb, rms, windowMetric } from './aec-shadow-score.mjs'

test('metric primitives preserve exact-zero and nearest-rank percentile contracts', () => {
  assert.equal(rms(new Float32Array(4800)), 0)
  assert.equal(peak(Float32Array.from([-3, 2, 1])), 3)
  assert.equal(db(1), 0)
  assert.ok(Math.abs(db(.1) + 20) < 1e-12)
  assert.equal(ratioDb(0, 0), 0)
  assert.ok(Math.abs(ratioDb(10, 1) - 20) < 1e-12)
  assert.equal(percentile([1, 2, 3, 4], .5), 2)
  assert.equal(percentile([1, 2, 3, 4], .95), 4)
  assert.equal(percentile([], .95), null)
  assert.equal(median([3, 1, 2]), 2)
})

test('window metrics separate full-error improvement, echo ERLE and noise growth', () => {
  const length = 4800
  const target = new Float32Array(length).fill(.01)
  const echo = new Float32Array(length).fill(.1)
  const input = Float32Array.from(target, (value, i) => value + echo[i])
  const aec = new Float32Array(length).fill(.01)
  const baseline = new Float32Array(length).fill(.11)
  const candidate = new Float32Array(length).fill(.02)
  const protocol = { windows: { activeTargetRmsThreshold: 1e-10, targetSilencePeakThreshold: 1e-12 } }
  const metric = windowMetric('test', 0, .1, input, target, echo, aec, baseline, candidate, protocol)
  assert.ok(Math.abs(metric.fullErrorImprovementDb - 20) < 1e-6)
  assert.ok(metric.rawToAecErrorImprovementDb > 300)
  assert.ok(Math.abs(metric.noiseRmsGrowthDb - db(.02 / .11)) < 1e-6)
  assert.ok(Math.abs(metric.noisePeakGrowthDb - db(.02 / .11)) < 1e-6)
  assert.ok(Math.abs(metric.candidateProjectedVoiceGainDb - db(2)) < 1e-9)

  const silentTarget = new Float32Array(length)
  const silent = windowMetric('silent', 0, .1, echo, silentTarget, echo, aec, baseline, candidate, protocol)
  assert.equal(silent.targetSilent, true)
  assert.ok(Math.abs(silent.echoOnlyErleDb - 20) < 1e-6)
  assert.ok(Math.abs(silent.finalEchoOnlyErleDb - db(.1 / .02)) < 1e-6)
})
