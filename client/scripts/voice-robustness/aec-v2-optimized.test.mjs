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

const { LinearReturnEcho: Original } = await import('./shared-selected-delay-return.ts')
const { LinearReturnEcho: Optimized } = await import('./shared-selected-delay-return-optimized.ts')
const { Fft: OriginalFft } = await import('./aecFft.ts')
const { Fft: OptimizedFft } = await import('./aecFft-optimized.ts')
const HOP = 480
const TOLERANCE = 2e-7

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
    else if (mode === 'quiet') incoming[i] = .00002 * random()
    else if (mode === 'no-echo') incoming[i] = .008 * Math.sin(2 * Math.PI * 317 * t + .3) + .0015 * random()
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

function compareCounters(actual, expected, context) {
  assert.equal(actual.state, expected.state, `${context}: state`)
  assert.equal(actual.delaySamples, expected.delaySamples, `${context}: delaySamples`)
  assert.equal(actual.updates, expected.updates, `${context}: updates`)
  assert.equal(actual.selectedBlocks, expected.selectedBlocks, `${context}: selectedBlocks`)
  assert.equal(actual.uncertainBlocks, expected.uncertainBlocks, `${context}: uncertainBlocks`)
  assert.equal(actual.rejectedDelayMoves, expected.rejectedDelayMoves, `${context}: rejectedDelayMoves`)
  assert.ok(close(actual.lower, expected.lower), `${context}: lower`)
  assert.ok(close(actual.upper, expected.upper), `${context}: upper`)
}

function runPair(blocks, mode = 'echo') {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  let maximum = 0, firstDifference = -1
  for (let block = 0; block < blocks; block++) {
    fillBlock(reference, incoming, block, mode)
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `${mode} block ${block}`)
    compareCounters(optimized, original, `${mode} block ${block}`)
    for (let i = 0; i < HOP; i++) {
      const difference = Math.abs(actual[i] - expected[i])
      maximum = Math.max(maximum, difference)
      if (difference !== 0 && firstDifference < 0) firstDifference = block
    }
  }
  return { original, optimized, maximum, firstDifference }
}

test('preserved JavaScript FFT clone is sample-exact against the historical FFT', () => {
  for (const size of [8, 32, 512, 1024, 4096]) {
    const original = new OriginalFft(size), optimized = new OptimizedFft(size)
    for (let pass = 0; pass < 4; pass++) {
      const random = randomSource(0x12345678 ^ size ^ pass)
      const expectedRe = Float32Array.from({ length: size }, () => random())
      const expectedIm = Float32Array.from({ length: size }, () => random())
      const actualRe = expectedRe.slice(), actualIm = expectedIm.slice()
      original.transform(expectedRe, expectedIm, pass & 1)
      optimized.transform(actualRe, actualIm, pass & 1)
      assert.ok(actualRe.every((value, i) => Object.is(value, expectedRe[i])), `real size=${size} pass=${pass}`)
      assert.ok(actualIm.every((value, i) => Object.is(value, expectedIm[i])), `imag size=${size} pass=${pass}`)
    }
  }
})

test('frozen echo/double-talk/delay-change stream preserves samples within 2e-7 and decisions exactly', t => {
  const result = runPair(1600)
  t.diagnostic(`maxAbs=${result.maximum}; firstDifferenceBlock=${result.firstDifference}; tolerance=${TOLERANCE}`)
  assert.ok(result.maximum <= TOLERANCE)
  assert.ok(result.firstDifference >= 0, 'packed FFT parity test must exercise its documented numeric tolerance')
  assert.equal(result.original.delaySamples, result.optimized.delaySamples)
  assert.equal(result.original.updates, result.optimized.updates)
})

test('silence and quiet controls remain sample-exact', () => {
  for (const mode of ['silence', 'quiet']) {
    const original = new Original(), optimized = new Optimized()
    const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
    const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
    for (let block = 0; block < 400; block++) {
      fillBlock(reference, incoming, block, mode)
      original.process(reference, incoming, expected)
      optimized.process(reference, incoming, actual)
      assert.ok(actual.every((value, i) => Object.is(value, expected[i])), `${mode} block ${block}`)
      compareCounters(optimized, original, `${mode} block ${block}`)
    }
  }
})

test('reset clears learned state and repeated frame buffers preserve parity', () => {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  for (let block = 0; block < 1000; block++) {
    fillBlock(reference, incoming, block)
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `pre-reset block ${block}`)
  }
  original.reset(); optimized.reset()
  compareCounters(optimized, original, 'after reset')
  for (let block = 0; block < 300; block++) {
    fillBlock(reference, incoming, block, 'silence')
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    assert.ok(actual.every(value => value === 0))
    assert.ok(actual.every((value, i) => Object.is(value, expected[i])))
    compareCounters(optimized, original, `post-reset silence block ${block}`)
  }
  for (let block = 0; block < 600; block++) {
    fillBlock(reference, incoming, block + 1000)
    original.process(reference, incoming, expected)
    optimized.process(reference, incoming, actual)
    compareBlock(actual, expected, `post-reset echo block ${block}`)
    compareCounters(optimized, original, `post-reset echo block ${block}`)
  }
})

test('future blocks cannot change the causal prefix', () => {
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const first = new Float32Array(HOP), second = new Float32Array(HOP)
  const a = new Optimized(), b = new Optimized()
  const prefix = 500
  for (let block = 0; block < prefix + 300; block++) {
    fillBlock(reference, incoming, block)
    a.process(reference, incoming, first)
    if (block < prefix) {
      b.process(reference, incoming, second)
      assert.ok(first.every((value, i) => Object.is(value, second[i])), `prefix block ${block}`)
    } else {
      for (let i = 0; i < HOP; i++) incoming[i] = incoming[i] * -.5 + .01 * Math.sin((block * HOP + i) * .013)
      b.process(reference, incoming, second)
    }
  }
})

test('invalid input errors and recovery after reset match the original', () => {
  const original = new Original(), optimized = new Optimized()
  const reference = new Float32Array(HOP), incoming = new Float32Array(HOP)
  const expected = new Float32Array(HOP), actual = new Float32Array(HOP)
  assert.throws(() => original.process(new Float32Array(479), incoming, expected), /Expected 48kHz 10ms blocks/)
  assert.throws(() => optimized.process(new Float32Array(479), incoming, actual), /Expected 48kHz 10ms blocks/)
  incoming[17] = NaN
  assert.throws(() => original.process(reference, incoming, expected), /Invalid audio input/)
  assert.throws(() => optimized.process(reference, incoming, actual), /Invalid audio input/)
  original.reset(); optimized.reset()
  fillBlock(reference, incoming, 0, 'silence')
  original.process(reference, incoming, expected); optimized.process(reference, incoming, actual)
  assert.ok(actual.every((value, i) => Object.is(value, expected[i])))
  compareCounters(optimized, original, 'post-error reset')
})

test('recorded direct-echo corpus stays within the same numeric tolerance when available', { skip: false }, async t => {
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
    original.process(referenceBlock, incomingBlock, expected)
    optimized.process(referenceBlock, incomingBlock, actual)
    compareBlock(actual, expected, `recorded block ${block}`)
    compareCounters(optimized, original, `recorded block ${block}`)
    for (let i = 0; i < HOP; i++) maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]))
  }
  t.diagnostic(`recordedBlocks=${blocks}; maxAbs=${maximum}; tolerance=${TOLERANCE}`)
  assert.ok(maximum <= TOLERANCE)
})
