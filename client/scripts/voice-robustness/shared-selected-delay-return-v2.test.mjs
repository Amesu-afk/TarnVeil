import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { ColdStartPolicy, AEC_V2_COLD_START_FRAMES, AEC_V2_COLD_LOCK_GOOD_BLOCKS,
  AEC_V2_COLD_LOCK_HARD_CAP_BLOCKS } = await import('./aec-cold-start-policy.ts')
const { LinearReturnEcho: Original } = await import('./shared-selected-delay-return.ts')
const { LinearReturnEcho: SharedV2, ColdCandidatePath } = await import('./shared-selected-delay-return-v2.ts')

function voice(at, frequency, scale) {
  const t = at / 48000
  return scale * (Math.sin(2 * Math.PI * frequency * t) + .35 * Math.sin(2 * Math.PI * frequency * 2.01 * t))
}

function fillStationary(block, reference, incoming) {
  for (let i = 0; i < 480; i++) {
    const at = block * 480 + i
    reference[i] = voice(at, 173, .04)
    incoming[i] = at >= 3840 ? .018 * voice(at - 3840, 173, 1) : 0
  }
}

test('cold acquisition opens only at 300 frames with the declared relaxed thresholds', () => {
  const policy = new ColdStartPolicy()
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES - 1, null, .99, 8, false), null)
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES, null, .90, 1, false), 'cold')
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES, null, .85, 2, false), 'cold')
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES, null, .85, 1, false), null)
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES, null, .849, 2, false), null)
  assert.equal(policy.classify(AEC_V2_COLD_START_FRAMES, 960, .99, 8, false), null)
  assert.equal(policy.classify(200, null, 0, 0, true), 'normal')
  assert.equal(policy.canMoveDelay(.90), true)
  assert.equal(policy.canMoveDelay(.899999), false)
})

test('cold lock freezes for 20 consecutive supported blocks and resets its streak', () => {
  const policy = new ColdStartPolicy()
  policy.startColdLock()
  assert.equal(policy.coldLocked, true)
  assert.equal(policy.coldConfirmed, false)
  for (let block = 0; block < 19; block++) policy.observeLockBlock(true, .95)
  assert.equal(policy.coldLocked, true)
  policy.observeLockBlock(true, .89)
  assert.equal(policy.coldGoodBlocks, 0)
  for (let block = 0; block < 19; block++) policy.observeLockBlock(true, .95)
  assert.equal(policy.coldLocked, true)
  policy.observeLockBlock(true, .90)
  assert.equal(policy.coldLocked, false)
  assert.equal(policy.coldConfirmed, true)
  assert.equal(policy.coldGoodBlocks, AEC_V2_COLD_LOCK_GOOD_BLOCKS)
  assert.equal(policy.coldAcquisitions, 1)
})

test('cold lock hard cap releases at 1000 blocks without claiming confirmation', () => {
  const policy = new ColdStartPolicy()
  policy.startColdLock()
  for (let block = 1; block < AEC_V2_COLD_LOCK_HARD_CAP_BLOCKS; block++) policy.observeLockBlock(false, 0)
  assert.equal(policy.coldLocked, true)
  policy.observeLockBlock(false, 0)
  assert.equal(policy.coldLocked, false)
  assert.equal(policy.coldConfirmed, false)
  assert.equal(policy.coldHardCapUnlocks, 1)
  policy.reset()
  assert.equal(policy.coldLocked, false)
  assert.equal(policy.coldConfirmed, false)
  assert.equal(policy.coldHardCapUnlocks, 0)
})

test('candidate cold lock freezes delay, trust and filter adaptation', () => {
  const path = new ColdCandidatePath()
  const reference = new Float32Array(480), incoming = new Float32Array(480), output = new Float32Array(480)
  for (let block = 0; block < 300 && path.delaySamples === null; block++) {
    for (let i = 0; i < 480; i++) {
      const at = block * 480 + i
      reference[i] = voice(at, 173, .04)
      incoming[i] = at >= 3840 ? .018 * voice(at - 3840, 173, 1) : 0
    }
    path.process(reference, incoming, output)
  }
  assert.notEqual(path.delaySamples, null)
  assert.equal(path.coldLocked, false)
  path.policy.startColdLock()
  const before = { delay: path.delaySamples, trust: path.currentTrust, updates: path.updates,
    revision: path.adaptationRevision, stats: path.coldStats }
  for (let block = 0; block < 8; block++) {
    for (let i = 0; i < 480; i++) {
      const at = (300 + block) * 480 + i
      reference[i] = voice(at, 269, .04)
      incoming[i] = at >= 7680 ? .018 * voice(at - 7680, 269, 1) : 0
    }
    path.process(reference, incoming, output)
    assert.equal(path.delaySamples, before.delay)
    assert.equal(path.currentTrust, before.trust)
    assert.equal(path.updates, before.updates)
    assert.equal(path.adaptationRevision, before.revision)
  }
  assert.equal(path.coldLocked, true)
  assert.equal(path.coldStats.acquisitions, before.stats.acquisitions)
})

test('stationary shared predictor remains sample exact while the candidate policy is inactive', () => {
  const original = new Original(), candidate = new SharedV2()
  const reference = new Float32Array(480), incoming = new Float32Array(480)
  const expected = new Float32Array(480), actual = new Float32Array(480)
  for (let block = 0; block < 800; block++) {
    fillStationary(block, reference, incoming)
    original.process(reference, incoming, expected)
    candidate.process(reference, incoming, actual)
    assert.ok(actual.every((value, i) => Object.is(value, expected[i])), `stationary shared block ${block}`)
  }
  assert.equal(candidate.selectedBlocks, original.selectedBlocks)
  assert.equal(candidate.rejectedDelayMoves, original.rejectedDelayMoves)
  assert.ok(Number.isFinite(candidate.removedPower) && candidate.removedPower > 0)
})

test('no-echo identity is bit exact and reset/dispose clear cold state', () => {
  const path = new SharedV2()
  const reference = new Float32Array(480), incoming = new Float32Array(480), output = new Float32Array(480)
  for (let block = 0; block < 360; block++) {
    for (let i = 0; i < 480; i++) {
      const at = block * 480 + i
      reference[i] = voice(at, 211, .03)
      incoming[i] = block % 3 === 0 ? 0 : voice(at, 367, .002)
    }
    output.fill(.123)
    path.process(reference, incoming, output)
    assert.ok(output.every((value, i) => Object.is(value, incoming[i])), `no-echo block ${block}`)
    assert.equal(path.removedPower, 0, `no-echo removed power block ${block}`)
  }
  assert.equal(path.coldStats.acquisitions, 0)
  path.reset()
  assert.deepEqual(path.coldStats, { locked: false, confirmed: false, lockBlocks: 0, goodBlocks: 0,
    hardCapUnlocks: 0, acquisitions: 0, delayRevision: 0, adaptationRevision: 0 })
  path.dispose()
  assert.equal(path.coldLocked, false)
  assert.equal(path.coldConfirmed, false)
})
