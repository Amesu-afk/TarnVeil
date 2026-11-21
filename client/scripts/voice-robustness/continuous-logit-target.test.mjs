import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attenuationOracle } from './continuous-logit-target.mjs'

test('continuous gain target reduces a mixed-bin error without forcing speech to zero', () => {
  const x = new Float32Array(1028), s = new Float32Array(1028), logits = new Float32Array(1542)
  x[20] = 2; s[20] = 1
  const r = attenuationOracle(x, s, logits, true)
  const gain = 1 / (1 + Math.exp(r.target[10] - 6))
  assert.ok(Math.abs(gain - .5) < 1e-7)
  assert.ok(Math.abs(r.enhancedDelta[20] + (2 / (1 + Math.exp(-6)) - 1)) < 1e-7)
  assert.notEqual(gain, 0)
})
test('clean controls and exact zero retain the original logits/correction', () => {
  const x = new Float32Array(1028).fill(.01), logits = new Float32Array(1542).fill(2)
  const clean = attenuationOracle(x, x, logits, false)
  assert.ok(clean.target.every(v => v === 2)); assert.ok(clean.enhancedDelta.every(v => v === 0))
  const zero = attenuationOracle(new Float32Array(1028), new Float32Array(1028), logits, true)
  assert.ok(zero.weights.every(v => v === 0)); assert.ok(zero.enhancedDelta.every(v => v === 0))
})
test('oracle does not worsen complex-bin error even under destructive interference', () => {
  let state = 17
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 * 2 - 1 }
  const x = Float32Array.from({ length: 1028 }, random), s = Float32Array.from({ length: 1028 }, random)
  const h = Float32Array.from({ length: 1542 }, () => random() * 8), result = attenuationOracle(x, s, h, true)
  for (let j = 0; j < 514; j++) {
    const sub = Math.floor(j / 257), bin = j % 257, at = j * 2, head = sub * 771 + bin
    const q = 1 / (1 + Math.exp(h[head] - 6)), real = .15 * Math.tanh(h[head + 257]), imag = .15 * Math.tanh(h[head + 514])
    const yr = x[at] * (q + real) - x[at + 1] * imag, yi = x[at + 1] * (q + real) + x[at] * imag
    const old = (yr - s[at]) ** 2 + (yi - s[at + 1]) ** 2
    const newer = (yr + result.enhancedDelta[at] - s[at]) ** 2 + (yi + result.enhancedDelta[at + 1] - s[at + 1]) ** 2
    assert.ok(newer <= old + 2e-7)
  }
})
