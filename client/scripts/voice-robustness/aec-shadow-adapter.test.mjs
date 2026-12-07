import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { AecShadowAdapter, AEC_SHADOW_BRIDGE_SAMPLES, AEC_SHADOW_COMMON_PREFIX_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_HOP } = await import('./aec-shadow-adapter.ts')

test('clock contract separates the common prefix from the fixed AEC bridge', () => {
  assert.equal(AEC_SHADOW_BRIDGE_SAMPLES, 480)
  assert.equal(AEC_SHADOW_COMMON_PREFIX_SAMPLES, 480)
  assert.equal(AEC_SHADOW_COMPENSATION_SAMPLES, 960)
})

test('fixed 480-sample bridge delays the unchanged candidate by exactly one hop', () => {
  const adapter = new AecShadowAdapter()
  const reference = new Float32Array(AEC_SHADOW_HOP)
  const blocks = Array.from({ length: 4 }, (_, block) => Float32Array.from({ length: AEC_SHADOW_HOP }, (_, i) => (block + 1) * 1e-4 + i * 1e-7))
  const output = new Float32Array(AEC_SHADOW_HOP)
  for (let block = 0; block < blocks.length; block++) {
    adapter.process(reference, blocks[block], output)
    if (block === 0) assert.ok(output.every(value => value === 0))
    else assert.ok(output.every((value, i) => Object.is(value, blocks[block - 1][i])), `bridge block ${block}`)
  }
  const stats = adapter.stats()
  assert.equal(stats.processedBlocks, 4)
  assert.equal(stats.identityBlocks, 4)
  assert.equal(stats.state, 'active')
})

test('common prefix plus AEC queue matches the identity baseline clock exactly', () => {
  const source = Float32Array.from({ length: 3 * AEC_SHADOW_HOP }, (_, i) => (i + 1) * 1e-5)
  const length = source.length + 3 * AEC_SHADOW_BRIDGE_SAMPLES
  const dry = new Float32Array(length), reference = new Float32Array(length), baseline = new Float32Array(length), output = new Float32Array(length)
  dry.set(source, AEC_SHADOW_COMMON_PREFIX_SAMPLES)
  baseline.set(source, AEC_SHADOW_COMPENSATION_SAMPLES)
  const adapter = new AecShadowAdapter()
  for (let at = 0; at < length; at += AEC_SHADOW_HOP) adapter.process(reference.subarray(at, at + AEC_SHADOW_HOP), dry.subarray(at, at + AEC_SHADOW_HOP), output.subarray(at, at + AEC_SHADOW_HOP))
  assert.ok(output.every((value, i) => Object.is(value, baseline[i])))
  assert.ok(output.subarray(AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES + source.length).every((value, i) => Object.is(value, source[i])))
})

test('adapter rejects wrong block sizes and non-finite samples', () => {
  const adapter = new AecShadowAdapter()
  const block = new Float32Array(AEC_SHADOW_HOP)
  assert.throws(() => adapter.process(block, block, new Float32Array(479)), /480-sample/)
  block[0] = NaN
  assert.throws(() => adapter.process(block, block, new Float32Array(AEC_SHADOW_HOP)), /non-finite/)
})

test('reset clears bridge, timing and identity history', () => {
  const adapter = new AecShadowAdapter()
  const block = new Float32Array(AEC_SHADOW_HOP).fill(.01)
  const output = new Float32Array(AEC_SHADOW_HOP)
  adapter.process(block, block, output)
  adapter.reset()
  const stats = adapter.stats()
  assert.equal(stats.processedBlocks, 0)
  assert.equal(stats.identityBlocks, 0)
  assert.equal(stats.p95Ms, null)
  assert.deepEqual(stats.identityBlockIndices, [])
  adapter.process(block, block, output)
  assert.ok(output.every(value => value === 0))
})
