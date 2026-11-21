import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calibrationProbe, loadDeepFilter, measureFixedDelay } from './deepfilter-offline.mjs'

const engine = await loadDeepFilter()
test('enabled-model calibration includes the delay skipped by native bypass', () => {
  const input = calibrationProbe()
  const bypass = measureFixedDelay(input, engine.process(input, 0).output)
  const enabled = measureFixedDelay(input, engine.process(input, 1).output, 10 ** (-1 / 20))
  const confirm = measureFixedDelay(input, engine.process(input, 2).output, 10 ** (-2 / 20))
  assert.equal(bypass.delay, 896)
  assert.equal(enabled.delay, 2336)
  assert.equal(confirm.delay, enabled.delay)
  assert.ok(enabled.maximumDifference < 1e-7)
})
test('actual95dB Worklet matches direct WASM including a partial final quantum', () => {
  const input = calibrationProbe().slice(0, 12347)
  const worklet = engine.process(input, 95), direct = engine.process(input, 95, false)
  const aligned = worklet.output.slice(2336, 2336 + input.length)
  assert.equal(aligned.length, 12347)
  assert.deepEqual(aligned, direct.output.slice(1440, 1440 + input.length))
  assert.ok(worklet.messages.some(m => m.type === 'frame'))
  assert.ok(!worklet.messages.some(m => m.type === 'runtime-failure'))
})
test('zero stays exact and invalid input cannot produce an apparent successful run', () => {
  assert.ok(engine.process(new Float32Array(12347), 95).output.every(x => x === 0))
  assert.throws(() => engine.process(new Float32Array([NaN])), /Finite mono PCM/)
  assert.throws(() => engine.process([0, 1]), /Finite mono PCM/)
  assert.throws(() => measureFixedDelay(calibrationProbe(), new Float32Array(100000)), /did not reconstruct/)
})
