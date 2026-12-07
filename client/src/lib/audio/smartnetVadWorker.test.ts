import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SmartNetVadResampler, SMARTNET_VAD_FILTER_DELAY_SAMPLES } from './smartnetVadResampler'

const mock = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('onnxruntime-web/wasm', () => ({
  env: { wasm: {}, logLevel: '' },
  Tensor: class { constructor(readonly type: string, readonly data: unknown, readonly dims: number[]) {} },
  InferenceSession: { create: async () => ({ outputNames: ['output','stateN'], run: mock.run }) },
}))
let worker: { onmessage: (event: { data: unknown }) => Promise<void>; postMessage: ReturnType<typeof vi.fn> }
let port: { onmessage: (event: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn>; start(): void; close(): void }
const valid = () => ({ output: { data: new Float32Array([.75]) }, stateN: { data: new Float32Array(256).fill(.1) } })
const send = (samples: Float32Array, sequence: number, generation = 0) =>
  port.onmessage({ data: { type: 'vad-block', samples, sequence, generation } })
const classifierSamples = (call: number) => mock.run.mock.calls[call][0].input.data.slice(64) as Float32Array
function tone(hz: number, length = 1536): Float32Array {
  return Float32Array.from({ length }, (_, i) => .02 * Math.sin(2 * Math.PI * hz * i / 48_000))
}
function rms(value: Float32Array): number {
  let sum = 0
  for (const sample of value) sum += sample * sample
  return Math.sqrt(sum / value.length)
}
function peak(value: Float32Array): number {
  let at = 0
  for (let i = 1; i < value.length; i++) if (value[i] > value[at]) at = i
  return at
}
function expectedClassifierSamples(current: Float32Array, lookahead: Float32Array): Float32Array {
  const resampler = new SmartNetVadResampler()
  const raw = new Float32Array(512), next = new Float32Array(512)
  const phase = SMARTNET_VAD_FILTER_DELAY_SAMPLES % 3, whole = Math.floor(SMARTNET_VAD_FILTER_DELAY_SAMPLES / 3)
  resampler.process(current, raw, phase); resampler.process(lookahead, next, phase)
  return Float32Array.from({ length: 512 }, (_, i) => {
    const at = i + whole
    return Math.max(-1, Math.min(1, (at < 512 ? raw[at] : next[at - 512]) * 8))
  })
}
beforeEach(async () => {
  vi.resetModules(); mock.run.mockReset().mockImplementation(async () => valid())
  worker = { onmessage: async () => {}, postMessage: vi.fn() }
  port = { onmessage: () => {}, postMessage: vi.fn(), start() {}, close() {} }
  vi.stubGlobal('self', worker)
  await import('./smartnetVadWorker')
  await worker.onmessage({ data: { type: 'init', modelUrl: 'test.onnx', ortBase: 'test/' } })
  await worker.onmessage({ data: { type: 'connect', port } })
  mock.run.mockClear(); worker.postMessage.mockClear()
})
afterEach(() => vi.unstubAllGlobals())
describe('Silero source-clock classification worker', () => {
  it('uses anti-aliased input, classifier-only gain8/clipping and recurrent context', async () => {
    const samples = Float32Array.from({ length: 1536 }, (_, i) => i / 1536), original = samples.slice()
    const silence = new Float32Array(1536)
    send(samples, 0); send(silence, 1)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalled())
    const feed = mock.run.mock.calls[0][0]
    expect(feed.input.dims).toEqual([1, 576])
    expect(feed.state.dims).toEqual([2, 1, 128])
    expect(feed.sr.data).toEqual(new BigInt64Array([16000n]))
    expect(feed.input.data.slice(0, 64)).toEqual(new Float32Array(64))
    expect(classifierSamples(0)).toEqual(expectedClassifierSamples(samples, silence))
    expect(classifierSamples(0).every(value => value >= -1 && value <= 1)).toBe(true)
    expect(classifierSamples(0).some(value => value === 1)).toBe(true)
    expect(samples).toEqual(original)
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'vad-result', generation: 0, sequence: 0, probability: .75 })

    send(silence, 2)
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledTimes(2))
    expect(mock.run.mock.calls[1][0].input.data.slice(0, 64)).toEqual(classifierSamples(0).slice(-64))
  })
  it('holds a VAD result for one 32 ms lookahead block without changing its source sequence', async () => {
    send(new Float32Array(1536), 0)
    await Promise.resolve()
    expect(port.postMessage.mock.calls.some(([message]) => message.type === 'vad-result')).toBe(false)
    send(new Float32Array(1536), 1)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vad-result', sequence: 0 }),
    ))
  })
  it('compensates the 31-sample FIR delay without moving a later source block', async () => {
    const first = new Float32Array(1536), second = new Float32Array(1536), third = new Float32Array(1536)
    second[93] = .02
    send(first, 0); send(second, 1); send(third, 2)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vad-result', sequence: 1 }),
    ))
    // x[93] belongs to 16 kHz sample 31, not the delayed FIR peak at 41/42.
    expect(peak(classifierSamples(1))).toBe(31)
  })
  it('keeps normal 1 kHz VAD input aligned and at its original level', async () => {
    const blocks = [tone(1000), tone(1000), tone(1000)]
    send(blocks[0], 0); send(blocks[1], 1); send(blocks[2], 2)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vad-result', sequence: 1, probability: .75 }),
    ))
    const actual = classifierSamples(1)
    const decimated = Float32Array.from({ length: 512 }, (_, i) => Math.fround(blocks[1][i * 3] * 8))
    expect(actual[0]).toBeCloseTo(decimated[0], 2)
    expect(rms(actual)).toBeCloseTo(rms(decimated), 3)
  })
  it('rejects a 12 kHz alias before it reaches the classifier', async () => {
    const blocks = [tone(12000), tone(12000), tone(12000)]
    send(blocks[0], 0); send(blocks[1], 1); send(blocks[2], 2)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vad-result', sequence: 1 }),
    ))
    const actual = classifierSamples(1)
    const decimated = Float32Array.from({ length: 512 }, (_, i) => Math.fround(blocks[1][i * 3] * 8))
    expect(rms(actual.subarray(100)) / rms(decimated.subarray(100))).toBeLessThan(.001)
  })
  it('discards an in-flight old generation and resets classifier and filter state', async () => {
    let finish!: (result: ReturnType<typeof valid>) => void
    mock.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const old = new Float32Array(1536).fill(.02)
    send(old, 0); send(old, 1)
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce())

    port.onmessage({ data: { type: 'reset', generation: 1 } })
    const impulse = new Float32Array(1536), silence = new Float32Array(1536)
    impulse[93] = .02
    send(impulse, 0, 1); send(silence, 1, 1)
    finish(valid())
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(port.postMessage.mock.calls[0][0]).toEqual({ type: 'vad-result', generation: 1, sequence: 0, probability: .75 })
    expect(mock.run.mock.calls[1][0].state.data).toEqual(new Float32Array(256))
    expect(classifierSamples(1)).toEqual(expectedClassifierSamples(impulse, silence))
  })
  it('fails once on invalid input order instead of emitting unreliable speech decisions', () => {
    const data = { type: 'vad-block', samples: new Float32Array(1536), sequence: 1, generation: 0 }
    port.onmessage({ data }); port.onmessage({ data })
    expect(port.postMessage).toHaveBeenCalledOnce()
    expect(port.postMessage.mock.calls[0][0].type).toBe('vad-failure')
    expect(mock.run).not.toHaveBeenCalled()
  })
  it.each([
    ['short', new Float32Array(1535)],
    ['non-finite', new Float32Array(1536).fill(NaN)],
  ] as const)('fails closed on a %s input without starting inference', (_label, samples) => {
    send(samples, 0); send(new Float32Array(1536), 0)
    expect(port.postMessage).toHaveBeenCalledOnce()
    expect(port.postMessage.mock.calls[0][0]).toEqual({ type: 'vad-failure', generation: 0, reason: 'vad-inference' })
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'failure' })
    expect(mock.run).not.toHaveBeenCalled()
  })
  it('resynchronises instead of dying when inference falls behind', async () => {
    let finish!: (result: ReturnType<typeof valid>) => void
    mock.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    for (let sequence = 0; sequence <= 17; sequence++) send(new Float32Array(1536), sequence)
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'vad-reset', generation: 0 })
    expect(port.postMessage.mock.calls.some(([message]) => message.type === 'vad-failure')).toBe(false)
    expect(worker.postMessage).not.toHaveBeenCalledWith({ type: 'failure' })
    expect(mock.run).toHaveBeenCalledOnce()

    finish(valid())
    await Promise.resolve()
    // The worklet may still have an old-sequence block in flight; it must be
    // ignored, not turned into a permanent VAD failure.
    send(new Float32Array(1536), 1)
    expect(port.postMessage.mock.calls.some(([message]) => message.type === 'vad-failure')).toBe(false)
    send(new Float32Array(1536), 0)
    send(new Float32Array(1536), 1)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'vad-result', generation: 0, sequence: 0, probability: .75 }),
    ))
  })
  it('answers liveness pings without running inference', async () => {
    port.onmessage({ data: { type: 'ping', id: 7 } })
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'pong', id: 7 })
    worker.postMessage.mockClear()
    await worker.onmessage({ data: { type: 'ping', id: 8 } })
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'pong', id: 8 })
    expect(mock.run).not.toHaveBeenCalled()
  })
  it('fails closed on a non-finite or out-of-range classifier result', async () => {
    mock.run.mockResolvedValueOnce({ output: { data: new Float32Array([NaN]) }, stateN: { data: new Float32Array(256) } })
    send(new Float32Array(1536), 0); send(new Float32Array(1536), 1)
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'vad-failure' })))
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'failure' })
  })
})
