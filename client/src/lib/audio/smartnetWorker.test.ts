import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_MAX_PENDING_HOPS, SMARTNET_SUBFRAMES } from './smartnetDsp'

const mock = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('onnxruntime-web/wasm', () => ({
  env: { wasm: {}, logLevel: '' },
  Tensor: class { constructor(readonly type: string, readonly data: Float32Array, readonly dims: number[]) {} },
  InferenceSession: { create: async () => ({
    inputNames: ['spectrum', 'fine_spectrum', 'hidden', 'previous_log_magnitude'],
    inputMetadata: [{}, {}, { shape: [1, 1, 512] }, {}], run: mock.run,
  }) },
}))

type Output = { enhanced: { data: Float32Array }; hidden_out: { data: Float32Array }; log_magnitude_out: { data: Float32Array } }
const valid = (): Output => ({ enhanced: { data: new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2) }, hidden_out: { data: new Float32Array(512) }, log_magnitude_out: { data: new Float32Array(SMARTNET_BINS) } })
let worker: { onmessage: (e: { data: unknown }) => Promise<void>; postMessage: ReturnType<typeof vi.fn> }
let sequence = 0, generation = 0
const reset = () => { sequence = 0; port.onmessage({ data: { type: 'reset', generation: ++generation } }) }
let port: { onmessage: (e: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn>; start: () => void; close: () => void }
const block = async () => {
  port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480).fill(0.02) } })
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalled())
}
beforeEach(async () => {
  sequence = 0; generation = 0
  vi.resetModules()
  worker = { onmessage: async () => {}, postMessage: vi.fn() }
  port = { onmessage: () => {}, postMessage: vi.fn(), start() {}, close() {} }
  vi.stubGlobal('self', worker)
  mock.run.mockReset().mockImplementation(async () => valid())
  await import('./smartnetWorker')
  await worker.onmessage({ data: { type: 'init', modelUrl: 'test.onnx', ortBase: 'test/' } })
  await worker.onmessage({ data: { type: 'connect', port } })
  worker.postMessage.mockClear()
  mock.run.mockClear()
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('SmartNet bounded development frame capture', () => {
  it('exposes the model speech head only for an integrated pause-protected call', async () => {
    mock.run.mockImplementation(async () => ({ ...valid(), auxiliary_logits: { data: new Float32Array([0, -2, -3]) } }))
    await worker.onmessage({ data: { type: 'connect', port, pauseSuppression: true } })
    await block()
    expect(mock.run.mock.calls[0][1]).toContain('auxiliary_logits')
    expect(port.postMessage.mock.calls[0][0].speechProbability).toBe(.5)
    await worker.onmessage({ data: { type: 'connect', port } })
    sequence = 0; port.postMessage.mockClear(); mock.run.mockClear()
    await block()
    expect(mock.run.mock.calls[0][1]).not.toContain('auxiliary_logits')
    expect(port.postMessage.mock.calls[0][0]).not.toHaveProperty('speechProbability')
  })
  it('records speech, transient and interferer heads in bounded development diagnostics', async () => {
    mock.run.mockImplementation(async () => ({ ...valid(), auxiliary_logits: { data: new Float32Array([0, -2, -3]) } }))
    await worker.onmessage({ data: { type: 'connect', port, pauseSuppression: true } })
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'aux-test', maxBlocks: 1 } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'aux-test' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames).toHaveLength(1)
    expect(captured.frames[0].speechProbability).toBe(.5)
    expect(captured.frames[0].transientProbability).toBeCloseTo(1 / (1 + Math.exp(2)), 6)
    expect(captured.frames[0].interfererProbability).toBeCloseTo(1 / (1 + Math.exp(3)), 6)
  })
  it('fails open when auxiliary logits are missing', async () => {
    await worker.onmessage({ data: { type: 'connect', port, pauseSuppression: true } })
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'aux-missing', maxBlocks: 1 } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'aux-missing' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames[0].speechProbability).toBeNaN()
    expect(captured.frames[0].transientProbability).toBeNaN()
    expect(captured.frames[0].interfererProbability).toBeNaN()
  })
  it('invalidates only the non-finite auxiliary head', async () => {
    mock.run.mockImplementation(async () => ({ ...valid(), auxiliary_logits: { data: new Float32Array([0, NaN, -3]) } }))
    await worker.onmessage({ data: { type: 'connect', port, pauseSuppression: true } })
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'aux-nan', maxBlocks: 1 } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'aux-nan' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames[0].speechProbability).toBe(.5)
    expect(captured.frames[0].transientProbability).toBeNaN()
    expect(captured.frames[0].interfererProbability).toBeCloseTo(1 / (1 + Math.exp(3)), 6)
  })
  it('clears auxiliary probabilities on reset before the next diagnostic frame', async () => {
    mock.run.mockImplementation(async () => ({ ...valid(), auxiliary_logits: { data: new Float32Array([0, -2, -3]) } }))
    await worker.onmessage({ data: { type: 'connect', port, pauseSuppression: true } })
    await block()
    reset()
    mock.run.mockImplementation(async () => valid())
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'aux-reset', maxBlocks: 1 } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'aux-reset' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames[0].speechProbability).toBeNaN()
    expect(captured.frames[0].transientProbability).toBeNaN()
    expect(captured.frames[0].interfererProbability).toBeNaN()
  })
  it('captures exact input hops and model output in order without changing processing', async () => {
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'frame-test', maxBlocks: 2 } })
    const inputs = [new Float32Array(480).map((_, i) => i / 4800), new Float32Array(480).fill(.01)]
    const originalInputs = inputs.map(x => x.slice())
    for (const input of inputs) {
      port.postMessage.mockClear()
      port.onmessage({ data: { type: 'block', samples: input, sequence: sequence++, generation } })
      await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalled())
    }
    const lastOutput = port.postMessage.mock.calls[0][0].samples.slice()
    port.postMessage.mockClear()
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'frame-test' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames).toHaveLength(2)
    expect(captured.inputs.slice(0, 480)).toEqual(originalInputs[0])
    expect(captured.inputs.slice(480)).toEqual(originalInputs[1])
    expect(captured.outputs.slice(480)).toEqual(lastOutput)
    expect(captured.frames.map((f: { sequence: number; startSample: number }) => [f.sequence, f.startSample])).toEqual([[0, -304], [1, 176]])
    expect(captured.frames.every((f: { startedMs: number; receivedMs: number; totalMs: number }) => f.startedMs >= f.receivedMs && f.totalMs >= 0)).toBe(true)
    expect(mock.run).toHaveBeenCalledTimes(3)
  })

  it('keeps generation identities and excludes a result invalidated during inference', async () => {
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'reset-test', maxBlocks: 2 } })
    let complete!: (value: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(resolve => { complete = resolve }))
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480) } })
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce())
    reset(); complete(valid())
    await new Promise(resolve => setTimeout(resolve, 0))
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'reset-test' } })
    const captured = worker.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0]
    expect(captured.frames).toHaveLength(1)
    expect(captured.frames[0]).toEqual(expect.objectContaining({ generation: 1, sequence: 0 }))
  })

  it.each([0, 4001, Infinity, 1.5])('rejects an invalid capture limit %s', async maxBlocks => {
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'invalid', maxBlocks } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'invalid' } })
    expect(worker.postMessage.mock.calls.some(([m]) => m.type.startsWith('diagnostic-'))).toBe(false)
  })

  it('ignores frame recording requests outside development', async () => {
    vi.stubEnv('DEV', false)
    await worker.onmessage({ data: { type: 'diagnostic-start', id: 'disabled', maxBlocks: 2 } })
    await block()
    await worker.onmessage({ data: { type: 'diagnostic-stop', id: 'disabled' } })
    expect(worker.postMessage.mock.calls.some(([m]) => m.type.startsWith('diagnostic-'))).toBe(false)
  })
})

describe('SmartNet inference output contract', () => {
  it('disconnects a parked stream and discards its queued and in-flight audio', async () => {
    const close = vi.spyOn(port, 'close')
    const oldMessage = port.onmessage
    let complete!: (value: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(resolve => { complete = resolve }))
    oldMessage({ data: { type: 'block', sequence: 0, generation: 0, samples: new Float32Array(480).fill(.02) } })
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce())
    await worker.onmessage({ data: { type: 'disconnect' } })
    expect(close).toHaveBeenCalledOnce()
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'disconnected' })
    oldMessage({ data: { type: 'block', sequence: 1, generation: 0, samples: new Float32Array(480).fill(.02) } })
    complete(valid())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mock.run).toHaveBeenCalledOnce()
    expect(port.postMessage).not.toHaveBeenCalled()
    const nextPort = { onmessage: (_event: { data: unknown }) => {}, postMessage: vi.fn(), start() {}, close() {} }
    await worker.onmessage({ data: { type: 'connect', port: nextPort } })
    nextPort.onmessage({ data: { type: 'block', sequence: 0, generation: 0, samples: new Float32Array(480).fill(.01) } })
    await vi.waitFor(() => expect(nextPort.postMessage).toHaveBeenCalledOnce())
    expect(nextPort.postMessage.mock.calls[0][0]).toEqual(expect.objectContaining({ type: 'block', sequence: 0 }))
  })
  it.each(['protect12-v1','protect12-bounded-v1'])('leaves protection inactive by default and configures %s for the selected call only', async profile => {
    const {SmartNetQuietProtection}=await import('./smartnetQuietProtection')
    const apply=vi.spyOn(SmartNetQuietProtection.prototype,'apply'),clear=vi.spyOn(SmartNetQuietProtection.prototype,'reset')
    await block()
    expect(apply).not.toHaveBeenCalled()
    await worker.onmessage({data:{type:'connect',port,quietProtection:profile}})
    sequence=0;generation=0;port.postMessage.mockClear();await block()
    expect(apply).toHaveBeenCalledOnce()
    expect(clear).toHaveBeenCalledOnce()
    reset()
    expect(clear).toHaveBeenCalledTimes(2)
    await worker.onmessage({data:{type:'connect',port}})
    sequence=0;generation=0;port.postMessage.mockClear();await block()
    expect(apply).toHaveBeenCalledOnce()
  })
  it.each(['protect12-v1','protect12-bounded-v1'])('discards an old %s frame when a pooled Worker is reconnected without protection', async profile => {
    const {SmartNetQuietProtection}=await import('./smartnetQuietProtection'),apply=vi.spyOn(SmartNetQuietProtection.prototype,'apply')
    await worker.onmessage({data:{type:'connect',port,quietProtection:profile}})
    let complete!:(value:Output)=>void
    mock.run.mockImplementationOnce(()=>new Promise<Output>(resolve=>{complete=resolve}))
    port.onmessage({data:{type:'block',sequence:sequence++,generation,samples:new Float32Array(480).fill(.01)}})
    await vi.waitFor(()=>expect(mock.run).toHaveBeenCalledOnce())
    await worker.onmessage({data:{type:'connect',port}})
    sequence=0;generation=0;complete(valid());await new Promise(resolve=>setTimeout(resolve,0))
    expect(apply).not.toHaveBeenCalled()
    expect(port.postMessage).not.toHaveBeenCalled()
    await block()
    expect(apply).not.toHaveBeenCalled()
  })
  it('returns the transferred input buffer after analysis and requests only the audio state outputs', async () => {
    const samples = new Float32Array(480).fill(.03)
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples } })
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(mock.run.mock.calls[0][1]).toEqual(['enhanced', 'hidden_out', 'log_magnitude_out'])
    expect(port.postMessage.mock.calls[0][0].samples).toBe(samples)
    expect(port.postMessage.mock.calls[0][1]).toEqual([samples.buffer])
    expect(samples.every(x => x === 0)).toBe(true)
    expect(mock.run.mock.calls[0][0].fine_spectrum.data.some((x: number) => x !== 0)).toBe(true)
  })
  it('warms the model before ready and discards the silent probe state before the first audio hop', async () => {
    mock.run.mockImplementation(async () => { const output = valid(); output.hidden_out.data.fill(.5); output.log_magnitude_out.data.fill(.25); return output })
    await worker.onmessage({ data: { type: 'init', modelUrl: 'test.onnx', ortBase: 'test/' } })
    expect(mock.run).toHaveBeenCalledTimes(5)
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'ready', runtime: 'wasm' })
    mock.run.mockClear()
    let firstHidden: Float32Array | null = null, firstMagnitude: Float32Array | null = null
    mock.run.mockImplementation(async feed => { firstHidden = feed.hidden.data.slice(); firstMagnitude = feed.previous_log_magnitude.data.slice(); return valid() })
    await block()
    expect(firstHidden!.every(x => x === 0)).toBe(true)
    expect(firstMagnitude!.every(x => x === 0)).toBe(true)
    expect(port.postMessage.mock.calls[0][0].sequence).toBe(0)
  })

  it('retains fixed input Tensor descriptors while carrying all recurrent values', async () => {
    const observed: { hidden: Float32Array; previous: Float32Array }[] = []
    mock.run.mockImplementation(async feed => {
      observed.push({ hidden: feed.hidden.data.slice(), previous: feed.previous_log_magnitude.data.slice() })
      const output = valid(); output.hidden_out.data.fill(observed.length / 4); output.log_magnitude_out.data.fill(observed.length / 8)
      return output
    })
    await block(); port.postMessage.mockClear(); await block()
    expect(mock.run.mock.calls[0][0]).toBe(mock.run.mock.calls[1][0])
    expect(observed[0].hidden.every(x => x === 0)).toBe(true)
    expect(observed[1].hidden.every(x => x === .25)).toBe(true)
    expect(observed[1].previous.every(x => x === .125)).toBe(true)
  })

  it('does not announce ready when the model produces invalid output during warmup', async () => {
    mock.run.mockImplementationOnce(async () => { const output = valid(); output.enhanced.data[0] = NaN; return output })
    await worker.onmessage({ data: { type: 'init', modelUrl: 'test.onnx', ortBase: 'test/' } })
    expect(worker.postMessage).not.toHaveBeenCalledWith({ type: 'ready' })
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: 'Invalid SmartNet model output' }))
  })

  it('uses the model hidden width and publishes a finite 480-sample hop', async () => {
    await block()
    const feed = mock.run.mock.calls[0][0]
    expect(feed.hidden.data.length).toBe(512)
    expect(feed.hidden.dims).toEqual([1, 1, 512])
    const result = port.postMessage.mock.calls[0][0]
    expect(result.type).toBe('block')
    expect(result.samples.length).toBe(480)
    expect(result.samples.every(Number.isFinite)).toBe(true)
  })
  it.each(['enhanced', 'hidden_out', 'log_magnitude_out'] as const)('rejects NaN in %s before publishing or preserving poisoned state', async (name) => {
    mock.run.mockImplementation(async () => { const r = valid(); r[name].data[7] = NaN; return r })
    await block()
    expect(port.postMessage.mock.calls).toEqual([[expect.objectContaining({ type: 'runtime-failure', reason: 'inference' })]])
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'runtime-failure', reason: 'inference' }))
    const calls = mock.run.mock.calls.length
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480) } })
    await Promise.resolve()
    expect(mock.run).toHaveBeenCalledTimes(calls)
  })
  it.each(['enhanced', 'hidden_out', 'log_magnitude_out'] as const)('rejects an incorrect shape for %s', async (name) => {
    mock.run.mockImplementation(async () => { const r = valid(); r[name].data = new Float32Array(3); return r })
    await block()
    expect(port.postMessage.mock.calls).toEqual([[expect.objectContaining({ type: 'runtime-failure', reason: 'inference' })]])
  })
  it('reports a thrown inference once and resets cleanly for an explicit retry', async () => {
    mock.run.mockRejectedValueOnce(Error('WASM failure'))
    await block()
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'runtime-failure', reason: 'inference' }))
    reset()
    port.postMessage.mockClear()
    await block()
    expect(port.postMessage.mock.calls[0][0].type).toBe('block')
  })
  it('discards an inference completed after reset instead of restoring old audio and state', async () => {
    let complete!: (result: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(resolve => { complete = resolve }))
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480).fill(.02) } })
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce())
    reset()
    const stale = valid(); stale.hidden_out.data.fill(.7)
    complete(stale)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(port.postMessage).not.toHaveBeenCalled()
    await block()
    expect(mock.run.mock.calls[1][0].hidden.data.every((x: number) => x === 0)).toBe(true)
  })
  it('ignores a stale inference rejection after reset and permits the next block', async () => {
    let reject!: (reason: Error) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>((_resolve, fail) => { reject = fail }))
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480).fill(.02) } })
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce())
    reset()
    reject(Error('old inference'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(port.postMessage).not.toHaveBeenCalled()
    await block()
    expect(port.postMessage.mock.calls[0][0].type).toBe('block')
  })

  it('queues a short inference spike and returns frames in source order', async () => {
    let complete!: (value: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(r => complete = r))
    for (let i = 0; i < 5; i++) port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480).fill(.02) } })
    expect(worker.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
    expect(mock.run).toHaveBeenCalledOnce()
    complete(valid())
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(5))
    expect(port.postMessage.mock.calls.map(([m]) => [m.sequence, m.generation, m.startSample])).toEqual([[0, 0, -304], [1, 0, 176], [2, 0, 656], [3, 0, 1136], [4, 0, 1616]])
  })

  it('bounds the pending queue and publishes no late successful result after overrun', async () => {
    let complete!: (value: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(r => complete = r))
    for (let i = 0; i <= SMARTNET_MAX_PENDING_HOPS; i++) port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480) } })
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'runtime-failure', reason: 'overrun', generation: 0 }))
    complete(valid())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(port.postMessage.mock.calls.some(([m]) => m.type === 'block')).toBe(false)
  })

  it('accepts a new capture while the old inference is still pending', async () => {
    let complete!: (value: Output) => void
    mock.run.mockImplementationOnce(() => new Promise<Output>(r => complete = r))
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480) } })
    reset()
    port.onmessage({ data: { type: 'block', sequence: sequence++, generation, samples: new Float32Array(480) } })
    complete(valid())
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledOnce())
    expect(port.postMessage.mock.calls[0][0]).toEqual(expect.objectContaining({ type: 'block', generation: 1, sequence: 0 }))
    expect(mock.run.mock.calls[1][0].hidden.data.every((x: number) => x === 0)).toBe(true)
  })
})
