import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { AecShadowAdapterV2, AEC_SHADOW_V2_HOP } = await import('./aec-shadow-adapter-v2.ts')

function block(value) {
  return Float32Array.from({ length: AEC_SHADOW_V2_HOP }, (_, i) => value + i * 1e-7)
}

test('v2 bridge delays AEC, raw mic and reference by exactly one hop', () => {
  const adapter = new AecShadowAdapterV2()
  const reference = [block(.01), block(.02), block(.03)]
  const input = [block(.04), block(.05), block(.06)]
  const raw = new Float32Array(AEC_SHADOW_V2_HOP), ref = new Float32Array(AEC_SHADOW_V2_HOP)
  const output = new Float32Array(AEC_SHADOW_V2_HOP)
  for (let index = 0; index < input.length; index++) {
    const evidence = adapter.process(reference[index], input[index], output, { rawMic: raw, reference: ref })
    assert.equal(typeof evidence.preciseReturn, 'boolean')
    if (index === 0) {
      assert.ok(output.every(value => value === 0))
      assert.ok(raw.every(value => value === 0))
      assert.ok(ref.every(value => value === 0))
      assert.equal(evidence.returnAbsent, true)
    } else {
      assert.ok(output.every((value, i) => Object.is(value, input[index - 1][i])))
      assert.ok(raw.every((value, i) => Object.is(value, input[index - 1][i])))
      assert.ok(ref.every((value, i) => Object.is(value, reference[index - 1][i])))
    }
  }
  assert.equal(adapter.stats().processedBlocks, 3)
  assert.equal(typeof adapter.stats().removedPower, 'number')
  assert.ok(Number.isFinite(adapter.stats().removedPower))
  adapter.dispose()
})

test('v2 adapter reset and dispose clear bridge, evidence and timing state', () => {
  const adapter = new AecShadowAdapterV2()
  const reference = block(.01), input = block(.02), output = new Float32Array(AEC_SHADOW_V2_HOP)
  adapter.process(reference, input, output)
  adapter.reset()
  assert.equal(adapter.stats().processedBlocks, 0)
  assert.equal(adapter.stats().p95Ms, null)
  assert.deepEqual(adapter.stats().identityBlockIndices, [])
  assert.equal(adapter.stats().cold.acquisitions, 0)
  adapter.process(reference, input, output)
  assert.ok(output.every(value => value === 0))
  adapter.dispose()
  assert.throws(() => adapter.process(reference, input, output), /disposed/)
})
