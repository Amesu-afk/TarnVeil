import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { readWav } from '../wav.mjs'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { LinearReturnEcho: Original, ColdCandidatePath: OriginalCold } = await import('./shared-selected-delay-return-v2.ts')
const { LinearReturnEcho: Optimized, ColdCandidatePath: OptimizedCold } = await import('./shared-selected-delay-return-v2-optimized.ts')
const { ColdStartPolicy } = await import('./aec-cold-start-policy.ts')
const HOP = 480
const TOLERANCE = 2e-7
const SELECTOR_TOLERANCE = 1e-6

function randomSource(seed = 0x6d2b79f5) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2147483648 - 1
  }
}

function referenceSample(at) {
  const t = at / 48000
  const envelope = .55 + .25 * Math.sin(2 * Math.PI * .71 * t) + .2 * Math.sin(2 * Math.PI * 1.93 * t + .4)
  return .055 * envelope * (Math.sin(2 * Math.PI * (151 * t + .6 * Math.sin(3 * t)))
    + .4 * Math.sin(2 * Math.PI * 421 * t + .2) + .17 * Math.sin(2 * Math.PI * 733 * t + .7))
}

function echoSample(at, delay) {
  if (at < delay) return 0
  const q = (at - delay) / 48000
  return .018 * (Math.sin(2 * Math.PI * (151 * q + .6 * Math.sin(3 * q)))
    + .4 * Math.sin(2 * Math.PI * 421 * q + .2) + .17 * Math.sin(2 * Math.PI * 733 * q + .7))
}

function fillBlock(reference, incoming, block, mode = 'echo') {
  const random = randomSource(0x9e3779b9 ^ block)
  const delay = block < 700 ? 3840 : 7680
  for (let i = 0; i < HOP; i++) {
    const at = block * HOP + i, t = at / 48000
    reference[i] = referenceSample(at)
    if (mode === 'silence') incoming[i] = 0
    else if (mode === 'no-echo') incoming[i] = block % 3 === 0 ? 0 : .002 * (Math.sin(2 * Math.PI * 367 * t + .3) + .35 * Math.sin(2 * Math.PI * 739 * t))
    else {
      incoming[i] = block < 1200 ? echoSample(at, delay) : 0
      if (block > 300 && block < 1100) {
        const q = (at - 3840) / 48000
        incoming[i] += .0035 * (Math.sin(2 * Math.PI * 233 * q + .8) + .35 * Math.sin(2 * Math.PI * 487 * q))
      }
      if (block > 1250) incoming[i] = .001 * random()
    }
  }
}

function close(a, b) {
  return Object.is(a, b) || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= TOLERANCE)
}

function compareBlock(actual, expected, context) {
  for (let i = 0; i < HOP; i++) assert.ok(close(actual[i], expected[i]), `${context}: sample ${i}, optimized=${actual[i]}, original=${expected[i]}`)
}

function compareState(actual, expected, context) {
  assert.equal(actual.state, expected.state, `${context}: state`)
  assert.equal(actual.delaySamples, expected.delaySamples, `${context}: delaySamples`)
  assert.equal(actual.updates, expected.updates, `${context}: updates`)
  assert.equal(actual.selectedBlocks, expected.selectedBlocks, `${context}: selectedBlocks`)
  assert.equal(actual.uncertainBlocks, expected.uncertainBlocks, `${context}: uncertainBlocks`)
  assert.equal(actual.rejectedDelayMoves, expected.rejectedDelayMoves, `${context}: rejectedDelayMoves`)
  assert.ok(Object.is(actual.lower, expected.lower) || (Number.isFinite(actual.lower) && Number.isFinite(expected.lower) && Math.abs(actual.lower - expected.lower) <= SELECTOR_TOLERANCE), `${context}: lower optimized=${actual.lower} original=${expected.lower}`)
  assert.ok(Object.is(actual.upper, expected.upper) || (Number.isFinite(actual.upper) && Number.isFinite(expected.upper) && Math.abs(actual.upper - expected.upper) <= SELECTOR_TOLERANCE), `${context}: upper optimized=${actual.upper} original=${expected.upper}`)
  assert.equal(actual.lower > .5, expected.lower > .5, `${context}: lower decision`)
  assert.equal(actual.upper < .5, expected.upper < .5, `${context}: upper decision`)
  assert.equal(actual.preciseReturn, expected.preciseReturn, `${context}: preciseReturn`)
  assert.equal(actual.returnAbsent, expected.returnAbsent, `${context}: returnAbsent`)
  assert.equal(actual.coldLocked, expected.coldLocked, `${context}: coldLocked`)
  assert.equal(actual.coldConfirmed, expected.coldConfirmed, `${context}: coldConfirmed`)
  assert.deepEqual(actual.coldStats, expected.coldStats, `${context}: coldStats`)
  assert.ok(close(actual.removedPower, expected.removedPower), `${context}: removedPower optimized=${actual.removedPower} original=${expected.removedPower}`)
}

function compareColdState(actual, expected, context) {
  assert.equal(actual.state, expected.state, `${context}: state`)
  assert.equal(actual.delaySamples, expected.delaySamples, `${context}: delaySamples`)
  assert.equal(actual.updates, expected.updates, `${context}: updates`)
  assert.equal(actual.rejectedDelayMoves, expected.rejectedDelayMoves, `${context}: rejectedDelayMoves`)
  assert.equal(actual.absenceBlocks, expected.absenceBlocks, `${context}: absenceBlocks`)
  assert.equal(actual.coherentUpdates, expected.coherentUpdates, `${context}: coherentUpdates`)
  assert.equal(actual.growthFreezes, expected.growthFreezes, `${context}: growthFreezes`)
  assert.ok(close(actual.currentTrust, expected.currentTrust), `${context}: currentTrust optimized=${actual.currentTrust} original=${expected.currentTrust}`)
  assert.equal(actual.coldLocked, expected.coldLocked, `${context}: coldLocked`)
  assert.equal(actual.coldConfirmed, expected.coldConfirmed, `${context}: coldConfirmed`)
  assert.deepEqual(actual.coldStats, expected.coldStats, `${context}: coldStats`)
  assert.ok(close(actual.removedPower, expected.removedPower), `${context}: removedPower`)
}

function stationaryBlock(reference, incoming, block, frequency = 173, delay = 3840) {
  const voice = at => Math.sin(2 * Math.PI * frequency * at / 48000) + .35 * Math.sin(2 * Math.PI * frequency * 2.01 * at / 48000)
  for (let i = 0; i < HOP; i++) {
    const at = block * HOP + i
    reference[i] = .04 * voice(at)
    incoming[i] = at >= delay ? .018 * voice(at - delay) : 0
  }
}

test('v2 .90 delay-move guard threshold is unchanged', () => {
  const policy = new ColdStartPolicy()
  assert.equal(policy.canMoveDelay(.90), true)
  assert.equal(policy.canMoveDelay(.899999), false)
})

test('frozen v2 echo/double-talk/delay-change stream preserves samples and policy telemetry', t => {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  let maximum = 0, firstDifference = -1
  for (let block = 0; block < 1600; block++) {
    fillBlock(reference, incoming, block)
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `echo block ${block}`)
    compareState(optimized, original, `echo block ${block}`)
    for (let i = 0; i < HOP; i++) {
      const difference = Math.abs(actual[i] - expected[i])
      maximum = Math.max(maximum, difference)
      if (difference !== 0 && firstDifference < 0) firstDifference = block
    }
  }
  t.diagnostic(`maxAbs=${maximum}; firstDifferenceBlock=${firstDifference}; tolerance=${TOLERANCE}`)
  assert.ok(maximum <= TOLERANCE)
  assert.ok(firstDifference >= 0)
})

test('v2 no-echo identity and removedPower telemetry stay sample-exact', () => {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  for (let block = 0; block < 400; block++) {
    fillBlock(reference, incoming, block, 'no-echo')
    expected.fill(.123); actual.fill(.123)
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    assert.ok(actual.every((value, i) => Object.is(value, expected[i])), `no-echo block ${block}`)
    assert.ok(actual.every((value, i) => Object.is(value, incoming[i])), `identity block ${block}`)
    assert.equal(optimized.removedPower, 0)
    compareState(optimized, original, `no-echo block ${block}`)
  }
  assert.equal(optimized.coldStats.acquisitions, 0)
})

test('cold candidate lock freezes delay, trust and adaptation, then confirms identically', t => {
  const original = new OriginalCold(), optimized = new OptimizedCold()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  let maximum = 0
  for (let block = 0; block < 300; block++) {
    stationaryBlock(reference, incoming, block)
    original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `acquire block ${block}`)
  }
  assert.notEqual(original.delaySamples, null)
  assert.notEqual(optimized.delaySamples, null)
  original.policy.startColdLock(); optimized.policy.startColdLock()
  const before = { delay: optimized.delaySamples, trust: optimized.currentTrust, updates: optimized.updates, revision: optimized.adaptationRevision }
  for (let block = 300; block < 308; block++) {
    stationaryBlock(reference, incoming, block, 269, 7680)
    original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `frozen block ${block}`)
    compareColdState(optimized, original, `frozen block ${block}`)
    assert.equal(optimized.delaySamples, before.delay)
    assert.equal(optimized.currentTrust, before.trust)
    assert.equal(optimized.updates, before.updates)
    assert.equal(optimized.adaptationRevision, before.revision)
  }
  let block = 308
  for (; block < 408 && (original.coldLocked || optimized.coldLocked); block++) {
    stationaryBlock(reference, incoming, block)
    original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `confirm block ${block}`)
    compareColdState(optimized, original, `confirm block ${block}`)
  }
  for (let i = 0; i < HOP; i++) maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]))
  assert.equal(optimized.coldLocked, false)
  assert.equal(optimized.coldConfirmed, true)
  assert.equal(optimized.coldStats.acquisitions, 1)
  t.diagnostic(`maxAbs=${maximum}; coldStats=${JSON.stringify(optimized.coldStats)}`)
})

test('v2 reset/dispose clear cold state and preserve post-reset identity', () => {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  for (let block = 0; block < 700; block++) {
    fillBlock(reference, incoming, block)
    original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `pre-reset block ${block}`)
  }
  original.reset(); optimized.reset()
  compareState(optimized, original, 'after reset')
  assert.deepEqual(optimized.coldStats, { locked: false, confirmed: false, lockBlocks: 0, goodBlocks: 0,
    hardCapUnlocks: 0, acquisitions: 0, delayRevision: 0, adaptationRevision: 0 })
  for (let block = 0; block < 200; block++) {
    fillBlock(reference, incoming, block, 'no-echo')
    original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
    assert.ok(actual.every((value, i) => Object.is(value, expected[i])))
    compareState(optimized, original, `post-reset block ${block}`)
  }
  original.dispose(); optimized.dispose()
  assert.equal(optimized.coldLocked, false)
  assert.equal(optimized.coldConfirmed, false)
  assert.deepEqual(optimized.coldStats, { locked: false, confirmed: false, lockBlocks: 0, goodBlocks: 0,
    hardCapUnlocks: 0, acquisitions: 0, delayRevision: 0, adaptationRevision: 0 })
})

test('recorded v2 direct-echo corpus preserves policy telemetry when available', { skip: false }, async t => {
  const stem = fileURLToPath(new URL('../../../output/voice-robustness-20261018/echo/p230-from-p225-direct-80ms-', import.meta.url))
  try { await access(`${stem}reference.wav`); await access(`${stem}input.wav`) } catch { return }
  const reference = readWav(await readFile(`${stem}reference.wav`)).samples
  const incoming = readWav(await readFile(`${stem}input.wav`)).samples
  const original = new Original(), optimized = new Optimized()
  const referenceBlock = new Float32Array(HOP), incomingBlock = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  let maximum = 0
  const blocks = Math.floor(reference.length / HOP)
  for (let block = 0; block < blocks; block++) {
    referenceBlock.set(reference.subarray(block * HOP, block * HOP + HOP))
    incomingBlock.set(incoming.subarray(block * HOP, block * HOP + HOP))
    original.process(referenceBlock, incomingBlock, expected); optimized.process(referenceBlock, incomingBlock, actual)
    compareBlock(actual, expected, `recorded block ${block}`)
    compareState(optimized, original, `recorded block ${block}`)
    for (let i = 0; i < HOP; i++) maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]))
  }
  t.diagnostic(`recordedBlocks=${blocks}; maxAbs=${maximum}; tolerance=${TOLERANCE}`)
  assert.ok(maximum <= TOLERANCE)
})
