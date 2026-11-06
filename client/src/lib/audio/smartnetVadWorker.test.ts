import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('onnxruntime-web/wasm', () => ({
  env: { wasm: {}, logLevel: '' },
  Tensor: class { constructor(readonly type: string, readonly data: unknown, readonly dims: number[]) {} },
  InferenceSession: { create: async () => ({ outputNames: ['output','stateN'], run: mock.run }) },
}))
let worker: { onmessage: (event: { data: unknown }) => Promise<void>; postMessage: ReturnType<typeof vi.fn> }
let port: { onmessage: (event: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn>; start(): void; close(): void }
const valid = () => ({ output: { data: new Float32Array([.75]) }, stateN: { data: new Float32Array(256).fill(.1) } })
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
  it('uses the frozen48k decimation, classifier-only gain8 and recurrent context', async () => {
    const samples = Float32Array.from({ length: 1536 }, (_, i) => i / 1536)
    port.onmessage({ data: { type: 'vad-block', samples, sequence: 0, generation: 0 } })
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalled())
    const feed = mock.run.mock.calls[0][0]
    expect(feed.input.data.slice(0,64)).toEqual(new Float32Array(64))
    expect(feed.input.data[65]).toBe(Math.fround(samples[3] * 8))
    expect(feed.input.data[575]).toBe(1)
    expect(samples[3]).toBe(Math.fround(3 / 1536))
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'vad-result', generation: 0, sequence: 0, probability: .75 })
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 1, generation: 0 } })
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledTimes(2))
    expect(mock.run.mock.calls[1][0].input.data.slice(0,64)).toEqual(new Float32Array(64).fill(1))
  })
  it('discards an in-flight old generation and resets the classifier state', async () => {
    let finish!: (result: ReturnType<typeof valid>) => void
    mock.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 0, generation: 0 } })
    port.onmessage({ data: { type: 'reset', generation: 1 } })
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 0, generation: 1 } })
    finish(valid())
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(port.postMessage.mock.calls[0][0]).toEqual({ type: 'vad-result', generation: 1, sequence: 0, probability: .75 })
    expect(mock.run.mock.calls[1][0].state.data).toEqual(new Float32Array(256))
  })
  it('fails once on invalid input order instead of emitting unreliable speech decisions', () => {
    const data = { type: 'vad-block', samples: new Float32Array(1536), sequence: 1, generation: 0 }
    port.onmessage({ data }); port.onmessage({ data })
    expect(port.postMessage).toHaveBeenCalledOnce()
    expect(port.postMessage.mock.calls[0][0].type).toBe('vad-failure')
    expect(mock.run).not.toHaveBeenCalled()
  })
  it('resynchronises instead of dying when inference falls behind', async () => {
    let finish!: (result: ReturnType<typeof valid>) => void
    mock.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    for (let sequence = 0; sequence <= 17; sequence++) {
      port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence, generation: 0 } })
    }
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'vad-reset', generation: 0 })
    expect(port.postMessage.mock.calls.some(([message]) => message.type === 'vad-failure')).toBe(false)
    expect(worker.postMessage).not.toHaveBeenCalledWith({ type: 'failure' })
    expect(mock.run).toHaveBeenCalledOnce()

    finish(valid())
    await Promise.resolve()
    // The worklet may still have an old-sequence block in flight; it must be
    // ignored, not turned into a permanent VAD failure.
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 1, generation: 0 } })
    expect(port.postMessage.mock.calls.some(([message]) => message.type === 'vad-failure')).toBe(false)
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 0, generation: 0 } })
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
    port.onmessage({ data: { type: 'vad-block', samples: new Float32Array(1536), sequence: 0, generation: 0 } })
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'vad-failure' })))
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'failure' })
  })
})
