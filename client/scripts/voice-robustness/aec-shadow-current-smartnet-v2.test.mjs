import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const { renderCurrentSmartNet } = await import('./aec-shadow-current-smartnet.ts')
const { renderCurrentSmartNetV2 } = await import('./aec-shadow-current-smartnet-v2.ts')

function fakeSmartNet(multires) {
  const inputNames = multires
    ? ['spectrum', 'fine_spectrum', 'hidden', 'previous_log_magnitude']
    : ['spectrum', 'hidden', 'previous_log_magnitude']
  const inputMetadata = inputNames.map(name => name === 'hidden' ? { shape: [1, 1, 4] } : { shape: [1] })
  return {
    inputNames,
    inputMetadata,
    async run(feeds) {
      return {
        enhanced: { data: (multires ? feeds.fine_spectrum.data : feeds.spectrum.data).slice() },
        hidden_out: { data: new Float32Array(4) },
        log_magnitude_out: { data: new Float32Array(513) },
        auxiliary_logits: { data: new Float32Array([10, 0, 0]) },
      }
    },
  }
}

const fakeVad = {
  inputNames: ['input', 'state', 'sr'],
  outputNames: ['probability', 'state_out'],
  async run() {
    return { probability: { data: new Float32Array([1]) }, state_out: { data: new Float32Array(256) } }
  },
}

function fixture(blocks = 30) {
  const input = new Float32Array(blocks * 480)
  for (let i = 0; i < input.length; i++) input[i] = .01 * Math.sin(2 * Math.PI * 233 * i / 48000)
  return input
}

test('v2 replay without sidechain is sample exact against the frozen current SmartNet replay', async () => {
  const input = fixture()
  const baseline = await renderCurrentSmartNet(input, fakeSmartNet(true), fakeVad)
  const candidate = await renderCurrentSmartNetV2(input, fakeSmartNet(true), fakeVad)
  assert.equal(candidate.multires, true)
  assert.equal(candidate.synthesisDelaySamples, 304)
  assert.equal(candidate.restoration, null)
  assert.deepEqual(candidate.samples, baseline.samples)
  assert.deepEqual(candidate.pauseStats, baseline.pauseStats)
})

test('an ineligible no-echo sidechain preserves the v2 replay bit for bit', async () => {
  const input = fixture()
  const baseline = await renderCurrentSmartNetV2(input, fakeSmartNet(true), fakeVad)
  const evidence = Array.from({ length: input.length / 480 }, () => ({ preciseReturn: false, coldConfirmed: false, returnAbsent: true }))
  const restored = await renderCurrentSmartNetV2(input, fakeSmartNet(true), fakeVad, {
    aec: input, rawMic: input, reference: new Float32Array(input.length), evidence,
  })
  assert.deepEqual(restored.samples, baseline.samples)
  assert.equal(restored.restoration.processedBlocks, evidence.length)
  assert.equal(restored.restoration.restoredBlocks, 0)
  assert.equal(restored.restoration.weight, 0)
})

test('legacy graph uses the exact FRAME-HOP 544-sample synthesis crop', async () => {
  const input = fixture(4)
  const rendered = await renderCurrentSmartNetV2(input, fakeSmartNet(false), fakeVad)
  assert.equal(rendered.multires, false)
  assert.equal(rendered.synthesisDelaySamples, 544)
  assert.equal(rendered.renderedSamples, input.length)
  assert.ok(rendered.samples.every(Number.isFinite))
})

test('sidechain clock and finite-value contracts fail explicitly', async () => {
  const input = fixture(2)
  const evidence = Array.from({ length: 2 }, () => ({ preciseReturn: false, coldConfirmed: false, returnAbsent: true }))
  await assert.rejects(() => renderCurrentSmartNetV2(input, fakeSmartNet(true), fakeVad, {
    aec: input, rawMic: input, reference: new Float32Array(input.length), evidence: evidence.slice(0, 1),
  }), /evidence clock/)
  const bad = input.slice(); bad[0] = NaN
  await assert.rejects(() => renderCurrentSmartNetV2(input, fakeSmartNet(true), fakeVad, {
    aec: bad, rawMic: input, reference: new Float32Array(input.length), evidence,
  }), /sidechain shape/)
})
