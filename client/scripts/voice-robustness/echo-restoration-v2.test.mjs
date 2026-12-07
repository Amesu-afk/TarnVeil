import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { EchoRestorationV2, AecV2WeightEnvelope, copyAecV2AlignedSidechain, aecV2AlignmentSamples,
  AEC_V2_MULTIRES_ALIGNMENT_SAMPLES, AEC_V2_LEGACY_ALIGNMENT_SAMPLES } = await import('./echo-restoration-v2.ts')

const eligible = { preciseReturn: true, coldConfirmed: false, returnAbsent: false }
const ineligible = { preciseReturn: false, coldConfirmed: false, returnAbsent: true }

function voice(at, frequency) {
  const t = at / 48000, phase = 2 * Math.PI * (frequency * t + .7 * Math.sin(t * 5))
  let value = 0
  for (let harmonic = 1; harmonic <= 14; harmonic++) value += Math.sin(phase * harmonic) / harmonic
  return value
}

function restorationBlock(sequence) {
  const aec = new Float32Array(480), raw = new Float32Array(480), reference = new Float32Array(480)
  for (let i = 0; i < 480; i++) {
    const at = sequence * 480 + i
    aec[i] = .01 * voice(at, 143)
    raw[i] = .02 * voice(at, 143)
    reference[i] = .03 * voice(at, 237)
  }
  return { aec, raw, reference }
}

test('impulse sidechain alignment is sample exact at 304 samples for multires and 544 for legacy', () => {
  assert.equal(aecV2AlignmentSamples(true), 304)
  assert.equal(aecV2AlignmentSamples(false), 544)
  assert.equal(AEC_V2_MULTIRES_ALIGNMENT_SAMPLES, 304)
  assert.equal(AEC_V2_LEGACY_ALIGNMENT_SAMPLES, 544)
  for (const multires of [true, false]) {
    const source = new Float32Array(1024)
    source[304] = 1
    const delay = aecV2AlignmentSamples(multires)
    const aligned = new Float32Array(1440), block = new Float32Array(480)
    for (let at = 0; at < aligned.length; at += 480) {
      copyAecV2AlignedSidechain(source, at, multires, block)
      aligned.set(block, at)
    }
    const expected = 304 + delay
    assert.equal(aligned[expected], 1)
    assert.equal(aligned.filter(value => value !== 0).length, 1)
  }
})

test('weight zero leaves every output bit unchanged, including an eligible cold guard', () => {
  const restore = new EchoRestorationV2()
  const aec = new Float32Array(480), raw = new Float32Array(480), reference = new Float32Array(480)
  for (let i = 0; i < 480; i++) {
    aec[i] = .01 * voice(i, 143); raw[i] = .02 * voice(i, 143); reference[i] = .03 * voice(i, 237)
  }
  const output = Float32Array.from({ length: 480 }, (_, i) => .008 * voice(i, 143))
  const before = output.slice()
  restore.process(aec, raw, reference, output, ineligible)
  assert.deepEqual(output, before)
  assert.equal(restore.currentWeight, 0)
  restore.process(aec, raw, reference, output, eligible)
  assert.deepEqual(output, before)
  assert.equal(restore.currentWeight, 0)
  assert.equal(restore.stats().restoredBlocks, 0)
})

test('eligible all-zero AEC block zeros neural output to avoid digital-zero ratio artifacts', () => {
  const restore = new EchoRestorationV2()
  const aec = new Float32Array(480), raw = new Float32Array(480).fill(.02), reference = new Float32Array(480).fill(.03)
  const output = new Float32Array(480).fill(.1)
  restore.process(aec, raw, reference, output, eligible)
  assert.ok(output.every(value => value === 0))
  assert.equal(restore.stats().zeroedBlocks, 1)
  assert.equal(restore.currentWeight, 0)
})

test('real residual guards arm restoration and the blend uses the frozen .9 alpha', () => {
  const restore = new EchoRestorationV2()
  let firstPositive = null
  for (let sequence = 0; sequence < 80; sequence++) {
    const { aec, raw, reference } = restorationBlock(sequence)
    const output = Float32Array.from({ length: 480 }, (_, i) => .008 * voice(sequence * 480 + i, 143))
    const before = output.slice()
    restore.process(aec, raw, reference, output, eligible)
    if (restore.currentWeight > 0) {
      firstPositive = { before, aec, output, weight: restore.currentWeight, target: restore.stats().targetWeight }
      break
    }
  }
  assert.ok(firstPositive, 'guarded independent voice never armed restoration')
  assert.equal(firstPositive.target, 1)
  assert.equal(firstPositive.weight, .5)
  for (let i = 0; i < 480; i++) {
    const expected = Math.fround(firstPositive.before[i] + .9 * firstPositive.weight * (firstPositive.aec[i] - firstPositive.before[i]))
    assert.ok(Object.is(firstPositive.output[i], expected), `blend sample ${i}`)
  }
})

test('weight envelope has an exact two-block attack and four-block release', () => {
  const envelope = new AecV2WeightEnvelope()
  envelope.advance(1)
  assert.equal(envelope.weight, .5)
  envelope.advance(1)
  assert.equal(envelope.weight, 1)
  for (const expected of [.75, .5, .25, 0]) {
    envelope.advance(0)
    assert.equal(envelope.weight, expected)
  }
  envelope.advance(0)
  assert.equal(envelope.weight, 0)
})

test('reset and dispose isolate generations and reject stale processing', () => {
  const restore = new EchoRestorationV2()
  const aec = new Float32Array(480), raw = new Float32Array(480).fill(.02), reference = new Float32Array(480).fill(.03)
  const output = new Float32Array(480).fill(.1)
  restore.process(aec, raw, reference, output, eligible)
  assert.equal(restore.stats().zeroedBlocks, 1)
  restore.reset()
  assert.deepEqual(restore.stats(), { processedBlocks: 0, eligibleBlocks: 0, guardedBlocks: 0,
    restoredBlocks: 0, zeroedBlocks: 0, weight: 0, targetWeight: 0, maxWeight: 0 })
  restore.dispose()
  assert.equal(restore.isDisposed, true)
  assert.throws(() => restore.process(aec, raw, reference, output, eligible), /disposed/)
})
