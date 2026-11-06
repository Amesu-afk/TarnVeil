import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

interface Port {
  onmessage: ((e: { data: unknown }) => void) | null
  postMessage: ReturnType<typeof vi.fn>
  start(): void
  close(): void
}
interface Processor {
  port: Port
  process(input: Float32Array[][], output: Float32Array[][]): boolean
}
let Processor: new (options?: { processorOptions?: { pauseSuppression?: boolean } }) => Processor
const port = (): Port => ({ onmessage: null, postMessage: vi.fn(), start() {}, close() {} })

beforeAll(async () => {
  vi.stubGlobal('AudioWorkletProcessor', class { readonly port = port() })
  vi.stubGlobal('registerProcessor', (_name: string, ctor: new () => Processor) => { Processor = ctor })
  await import('./smartnetWorklet')
})
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); vi.stubGlobal('currentFrame', undefined) })
afterAll(() => vi.unstubAllGlobals())

describe('SmartNet bounded development source clocks', () => {
  it('runs the integrated pause gate, keeps its clock on failure and resets both classifier generations', () => {
    const p = new Processor({ processorOptions: { pauseSuppression: true } }), neural = port(), vad = port()
    const output = new Float32Array(128), input = new Float32Array(128).fill(.02)
    neural.postMessage.mockImplementation(m => {
      if (m.type === 'block') neural.onmessage!({ data: { ...m, startSample: m.sequence * 480 - 304, speechProbability: 0 } })
    })
    vad.postMessage.mockImplementation(m => {
      if (m.type === 'vad-block') vad.onmessage!({ data: { type: 'vad-result', sequence: m.sequence, generation: m.generation, probability: 0 } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: neural } })
    p.port.onmessage!({ data: { type: 'vad-connect', port: vad } })
    for (let i = 0; i < 500; i++) p.process([[input]], [[output]])
    const stats = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'stats').at(-1)![0]
    expect(stats.playbackDelaySamples).toBe(2352)
    expect(stats.pauseGate.attenuatedSamples).toBeGreaterThan(1000)
    expect(output.every(v => Math.abs(v - Math.fround(.02 * 10 ** (-18 / 20))) < 1e-8)).toBe(true)
    vad.onmessage!({ data: { type: 'vad-failure', generation: 0 } })
    for (let i = 0; i < 30; i++) p.process([[input]], [[output]])
    // Losing VAD degrades to the SmartNet head; it does not disable the gate.
    expect(output.every(v => Math.abs(v - Math.fround(.02 * 10 ** (-18 / 20))) < 1e-8)).toBe(true)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
    p.port.onmessage!({ data: { type: 'RESET' } })
    expect(vad.postMessage).toHaveBeenCalledWith({ type: 'reset', generation: 1 })
    vad.onmessage!({ data: { type: 'vad-failure', generation: 0 } })
    for (let i = 0; i < 500; i++) p.process([[input]], [[output]])
    expect(output[0]).toBeCloseTo(.02 * 10 ** (-18 / 20), 7)
    p.port.onmessage!({ data: { type: 'DISCONNECT' } })
    vad.postMessage.mockClear()
    for (let i = 0; i < 30; i++) p.process([[input]], [[output]])
    expect(vad.postMessage).not.toHaveBeenCalled()
    expect(output.every(v => v === 0)).toBe(true)
  })

  it('accepts a fresh VAD sequence after an overflow resync without restarting SmartNet', () => {
    const p = new Processor({ processorOptions: { pauseSuppression: true } }), neural = port(), vad = port()
    const input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    neural.postMessage.mockImplementation(m => {
      if (m.type === 'block') neural.onmessage!({ data: { ...m, startSample: m.sequence * 480 - 304, speechProbability: 0 } })
    })
    vad.postMessage.mockImplementation(m => {
      if (m.type === 'vad-block') vad.onmessage!({ data: { type: 'vad-result', sequence: m.sequence, generation: m.generation, probability: 0 } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: neural } })
    p.port.onmessage!({ data: { type: 'vad-connect', port: vad } })
    for (let i = 0; i < 20; i++) p.process([[input]], [[output]])
    vad.postMessage.mockClear()
    vad.onmessage!({ data: { type: 'vad-reset', generation: 0 } })
    for (let i = 0; i < 40; i++) p.process([[input]], [[output]])
    expect(vad.postMessage).toHaveBeenCalled()
    expect(vad.postMessage.mock.calls[0][0].sequence).toBe(0)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })

  it('protects speech on either model evidence and keeps the gate on the model head after VAD failure', () => {
    for (const failure of [false, true]) {
      const p = new Processor({ processorOptions: { pauseSuppression: true } }), neural = port(), vad = port()
      const output = new Float32Array(128), input = new Float32Array(128).fill(1e-7)
      neural.postMessage.mockImplementation(m => {
        if (m.type === 'block') neural.onmessage!({ data: { ...m, startSample: m.sequence * 480 - 304, speechProbability: .5 } })
      })
      vad.postMessage.mockImplementation(m => {
        if (m.type === 'vad-block') vad.onmessage!({ data: { type: 'vad-result', sequence: m.sequence, generation: m.generation, probability: 0 } })
      })
      p.port.onmessage!({ data: { type: 'connect', port: neural } })
      if (failure) p.port.onmessage!({ data: { type: 'PAUSE_DISABLE' } })
      else p.port.onmessage!({ data: { type: 'vad-connect', port: vad } })
      for (let i = 0; i < 500; i++) p.process([[input]], [[output]])
      expect(output).toEqual(input)
    }
  })
  it('stops sending inference hops after its stream is disconnected for parking', () => {
    const p = new Processor(), worker = port(), output = new Float32Array(128)
    const close = vi.spyOn(worker, 'close')
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128).fill(.02)]], [[output]])
    worker.postMessage.mockClear()
    p.port.onmessage!({ data: { type: 'DISCONNECT' } })
    for (let i = 0; i < 40; i++) p.process([[new Float32Array(128).fill(.02)]], [[output]])
    expect(close).toHaveBeenCalledOnce()
    expect(worker.postMessage).not.toHaveBeenCalled()
    expect(output.every(s => s === 0)).toBe(true)
  })
  it('starts the hop grid at the connected input, after idle initialization quanta', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    worker.postMessage.mockImplementation(m => {
      if (m.type === 'block') worker.onmessage!({ data: { ...m, startSample: m.sequence * 480 - 304 } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 500; i++) {
      vi.stubGlobal('currentFrame', i * 128)
      p.process([[]], [[out]])
    }
    expect(worker.postMessage.mock.calls.filter(([m]) => m.type === 'block')).toHaveLength(0)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
    expect(out.every(v => v === 0)).toBe(true)

    p.port.onmessage!({ data: { type: 'diagnostic-start', id: 'connected-clock', maxBlocks: 1 } })
    for (let i = 0; i < 4; i++) {
      vi.stubGlobal('currentFrame', 64000 + i * 128)
      p.process([[new Float32Array(128).fill(.02)]], [[out]])
    }
    p.port.onmessage!({ data: { type: 'diagnostic-stop', id: 'connected-clock' } })
    const frames = p.port.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0].frames
    expect(frames[0]).toEqual(expect.objectContaining({ sequence: 0, inputStartFrame: 64000 }))
    const block = worker.postMessage.mock.calls.find(([m]) => m.type === 'block')![0]
    expect(block.samples.every((x: number) => x === Math.fround(.02))).toBe(true)
  })

  it('continues the existing source clock through a temporary disconnection', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    worker.postMessage.mockImplementation(m => {
      if (m.type === 'block') worker.onmessage!({ data: { ...m, startSample: m.sequence * 480 - 304 } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128).fill(.02)]], [[out]])
    for (let i = 0; i < 8; i++) p.process([[]], [[out]])
    const blocks = worker.postMessage.mock.calls.filter(([m]) => m.type === 'block').map(([m]) => m)
    expect(blocks.map(m => m.sequence)).toEqual([0, 1, 2])
    expect(blocks[2].samples.every((x: number) => x === 0)).toBe(true)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })

  it('reuses returned hop buffers across actual transfer/detach ownership without corrupting queued audio', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    const sent: Float32Array[] = [], originals: Float32Array[] = []
    worker.postMessage.mockImplementation((m, transfer) => {
      if (m.type !== 'block') return
      originals.push(m.samples)
      const owned = structuredClone(m, { transfer })
      sent.push(owned.samples.slice())
      // A passthrough result has the model's source timestamp and returns the
      // same owned buffer, exactly as the Worker does after synthesis.
      const result = structuredClone({ ...owned, startSample: owned.sequence * 480 - 304 }, { transfer: [owned.samples.buffer] })
      worker.onmessage!({ data: result })
    })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 500; i++) p.process([[new Float32Array(128).fill(.02)]], [[out]])
    expect(sent.every(x => x.length === 480 && x.every(v => v === Math.fround(.02)))).toBe(true)
    expect(originals.every(x => x.byteLength === 0)).toBe(true)
    const stats = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'stats').at(-1)![0]
    expect(stats.hopBuffersCreated).toBeLessThanOrEqual(8)
    expect(stats.hopBuffersReused).toBeGreaterThan(80)
    expect(stats.underrunSamples).toBe(0)
    expect(out.every(Number.isFinite)).toBe(true)
  })
  it('records actual hop origins and receipts with a strict capture limit', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'diagnostic-start', id: 'clock-test', maxBlocks: 2 } })
    worker.postMessage.mockImplementation(m => {
      if (m.type === 'block') worker.onmessage!({ data: { type: 'block', sequence: m.sequence, generation: m.generation,
        startSample: m.sequence * 480 - 304, samples: new Float32Array(480) } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 12; i++) {
      vi.stubGlobal('currentFrame', 48000 + i * 128)
      p.process([[new Float32Array(128)]], [[out]])
    }
    p.port.onmessage!({ data: { type: 'diagnostic-stop', id: 'clock-test' } })
    const frames = p.port.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0].frames
    expect(frames).toHaveLength(2)
    expect(frames[0]).toEqual(expect.objectContaining({ sequence: 0, generation: 0, inputStartFrame: 48000,
      sentFrame: 48384, receivedFrame: 48384, resultStartSample: -304 }))
    expect(frames[1].inputStartFrame).toBe(48480)
    expect(worker.postMessage.mock.calls.filter(([m]) => m.type === 'block')).toHaveLength(3)
  })

  it('retains separate hop identities when the capture includes a reset', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'diagnostic-start', id: 'clock-reset', maxBlocks: 2 } })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    vi.stubGlobal('currentFrame', 48000)
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128)]], [[out]])
    p.port.onmessage!({ data: { type: 'RESET' } })
    vi.stubGlobal('currentFrame', 96000)
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128)]], [[out]])
    worker.onmessage!({ data: { type: 'block', generation: 1, sequence: 0, startSample: -304, samples: new Float32Array(480) } })
    p.port.onmessage!({ data: { type: 'diagnostic-stop', id: 'clock-reset' } })
    const frames = p.port.postMessage.mock.calls.find(([m]) => m.type === 'diagnostic-result')![0].frames
    expect(frames[0]).toEqual(expect.objectContaining({ generation: 0, receivedFrame: null, inputStartFrame: 48000 }))
    expect(frames[1]).toEqual(expect.objectContaining({ generation: 1, receivedFrame: 96000, inputStartFrame: 96000 }))
  })

  it('ignores frame recording requests outside development', () => {
    vi.stubEnv('DEV', false)
    const p = new Processor()
    p.port.onmessage!({ data: { type: 'diagnostic-start', id: 'disabled', maxBlocks: 2 } })
    p.port.onmessage!({ data: { type: 'diagnostic-stop', id: 'disabled' } })
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type.startsWith('diagnostic-'))).toBe(false)
  })
})

describe('SmartNet worker input backpressure', () => {
  it.each([new Float32Array(480).fill(NaN), new Float32Array(479)])('rejects invalid processed blocks and preserves raw audio', (samples) => {
    const p = new Processor(), worker = port(), input = new Float32Array(128).fill(0.02), output = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    worker.onmessage!({ data: { type: 'block', samples, generation: 0, sequence: 0, startSample: -304 } })
    p.process([[input]], [[output]])
    expect(output).toEqual(input)
    expect(p.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'runtime-failure', reason: 'inference' }))
  })

  it('emits liveness messages even when the input is disconnected', () => {
    const p = new Processor(), output = new Float32Array(128)
    for (let i = 0; i < 300; i++) p.process([], [[output]])
    expect(p.port.postMessage.mock.calls.filter(([m]) => m.type === 'frame')).toHaveLength(3)
    expect(output.every(v => v === 0)).toBe(true)
  })
  it('fails open promptly when synchronous inference cannot consume queued microphone hops', () => {
    const p = new Processor(), worker = port(), input = new Float32Array(128).fill(0.02), output = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 100; i++) p.process([[input]], [[output]])
    expect(p.port.postMessage.mock.calls.filter(([m]) => m.type === 'runtime-failure')).toEqual([[expect.objectContaining({ type: 'runtime-failure', reason: 'overrun' })]])
    expect(output).toEqual(input)
    const sent = worker.postMessage.mock.calls.length
    for (let i = 0; i < 200; i++) p.process([[input]], [[output]])
    expect(worker.postMessage).toHaveBeenCalledTimes(sent)
  })

  it('keeps processing an acknowledged stream and can restart after overload', () => {
    const p = new Processor(), worker = port(), input = new Float32Array(128).fill(0.02), output = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 100; i++) p.process([[input]], [[output]])
    p.port.onmessage!({ data: { type: 'RESET' } })
    worker.postMessage.mockImplementation((m: { type: string; sequence: number; generation: number }) => {
      if (m.type === 'block') worker.onmessage!({ data: { type: 'block', samples: new Float32Array(480).fill(0.01),
        sequence: m.sequence, generation: m.generation, startSample: m.sequence * 480 - 304 } })
    })
    p.port.postMessage.mockClear()
    for (let i = 0; i < 3750; i++) p.process([[input]], [[output]])
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
    expect(output.every(Number.isFinite)).toBe(true)
    expect(worker.postMessage.mock.calls.filter(([m]) => m.type === 'block').length).toBeGreaterThan(950)
  })

  it('downmixes stereo rather than discarding speech in the right channel', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128), new Float32Array(128).fill(.2)]], [[out]])
    const sent = worker.postMessage.mock.calls.find(([m]) => m.type === 'block')![0]
    expect(sent.samples.every((x: number) => Math.abs(x - .1) < 1e-7)).toBe(true)
  })

  it.each(['late', 'failure'] as const)('preserves source positions across %s including a partial hop boundary', kind => {
    const p = new Processor(), worker = port(), jobs: { due: number; data: unknown }[] = []
    let quantum = 0, due = -100, delay = 0
    const value = (sample: number) => sample < 0 ? 0 : (sample + 4096) / 1048576
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    worker.postMessage.mockImplementation((m: { type: string; sequence: number; generation: number }) => {
      if (m.type !== 'block') return
      due = Math.max(quantum, due) + (kind === 'late' && m.sequence === 50 ? 40 : 2)
      jobs.push({ due, data: { type: 'block', sequence: m.sequence, generation: m.generation,
        startSample: m.sequence * 480 - 304, samples: Float32Array.from({ length: 480 }, (_, i) => value(m.sequence * 480 - 304 + i)) } })
    })
    for (; quantum < 900; quantum++) {
      while (jobs.length && jobs[0].due <= quantum) worker.onmessage!({ data: jobs.shift()!.data })
      if (kind === 'failure' && quantum === 500) worker.onmessage!({ data: { type: 'runtime-failure', reason: 'inference', generation: 0 } })
      const input = Float32Array.from({ length: 128 }, (_, i) => value(quantum * 128 + i)), out = new Float32Array(128)
      p.process([[input]], [[out]])
      const stats = p.port.postMessage.mock.calls.find(([m]) => m.type === 'stats')?.[0]
      if (stats) delay = stats.playbackDelaySamples
      if (quantum < 80) continue
      for (let i = 0; i < 128; i++) expect(out[i]).toBeCloseTo(value(quantum * 128 + i - delay), 7)
    }
    expect(delay).toBeGreaterThan(304)
    expect(delay).toBeGreaterThanOrEqual(1872)
    expect(delay).toBeLessThan(2016)
    if (kind === 'late') expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })

  it('ignores stale frames/failures after reset without poisoning the new capture', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    p.port.onmessage!({ data: { type: 'RESET' } })
    worker.onmessage!({ data: { type: 'runtime-failure', generation: 0, reason: 'overrun' } })
    worker.onmessage!({ data: { type: 'block', generation: 0, samples: new Float32Array(480).fill(NaN) } })
    for (let i = 0; i < 4; i++) p.process([[new Float32Array(128)]], [[out]])
    expect(worker.postMessage.mock.calls.find(([m]) => m.type === 'block')![0].generation).toBe(1)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })

  it('reports the native source clock and renews it after RESET', () => {
    const p = new Processor(), out = new Float32Array(128)
    p.port.onmessage!({ data: { type: 'BYPASS' } })
    vi.stubGlobal('currentFrame', 48000)
    p.process([[new Float32Array(128)]], [[out]])
    expect(p.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'stats', sourceOriginFrame: 48000,
      bypassSamples: 128, processedSamples: 0, underrunSamples: 0 }))
    p.port.onmessage!({ data: { type: 'RESET' } })
    p.port.onmessage!({ data: { type: 'BYPASS' } })
    vi.stubGlobal('currentFrame', 96000)
    p.process([[new Float32Array(128)]], [[out]])
    expect(p.port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'stats', sourceOriginFrame: 96000,
      bypassSamples: 128, processedSamples: 0, underrunSamples: 0 }))
    vi.stubGlobal('currentFrame', undefined)
  })

  it('waits for the Worker channel before starting the source clock on a cold load', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128), input = new Float32Array(128).fill(.02)
    vi.stubGlobal('currentFrame', 48000)
    for (let i = 0; i < 100; i++) p.process([[input]], [[out]])
    expect(out.every(x => x === 0)).toBe(true)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'stats')).toBe(false)
    worker.postMessage.mockImplementation((m: { type: string; sequence: number; generation: number }) => {
      if (m.type === 'block') worker.onmessage!({ data: { type: 'block', sequence: m.sequence, generation: m.generation,
        startSample: m.sequence * 480 - 304, samples: new Float32Array(480).fill(.01) } })
    })
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    vi.stubGlobal('currentFrame', 60800)
    for (let i = 0; i < 400; i++) p.process([[input]], [[out]])
    const last = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'stats').at(-1)![0]
    expect(last).toEqual(expect.objectContaining({ sourceOriginFrame: 60800, bypassSamples: 0, underrunSamples: 0 }))
    expect(last.playbackDelaySamples).toBeGreaterThan(304)
    expect(last.processedSamples).toBe(379 * 128 - last.playbackDelaySamples)
    expect(out.every(x => Math.abs(x - .01) < 1e-7)).toBe(true)
    vi.stubGlobal('currentFrame', undefined)
  })

  it('budgets ordinary inference time even when the first result arrives immediately', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128), input = new Float32Array(128).fill(.02)
    const jobs: { due: number; data: unknown }[] = []
    let quantum = 0
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    worker.postMessage.mockImplementation((m: { type: string; sequence: number; generation: number }) => {
      if (m.type !== 'block') return
      const data = { type: 'block', sequence: m.sequence, generation: m.generation,
        startSample: m.sequence * 480 - 304, samples: new Float32Array(480).fill(.01) }
      if (m.sequence === 0) worker.onmessage!({ data })
      else jobs.push({ due: quantum + 3, data }) // 8 ms, within the 10 ms inference budget.
    })
    for (; quantum < 800; quantum++) {
      while (jobs.length && jobs[0].due <= quantum) worker.onmessage!({ data: jobs.shift()!.data })
      p.process([[input]], [[out]])
    }
    const last = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'stats').at(-1)![0]
    expect(last.underrunSamples).toBe(0)
    expect(last.bypassSamples).toBe(0)
    expect(last.lateBlocks).toBe(0)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
    expect(out.every(x => Math.abs(x - .01) < 1e-7)).toBe(true)
  })

  it('retains processed speech across a short 19 ms computation/delivery spike at a fixed delay', () => {
    const p = new Processor(), worker = port(), out = new Float32Array(128), input = new Float32Array(128).fill(.02)
    const jobs: { due: number; data: unknown }[] = []
    let quantum = 0, lastDue = 0
    p.port.onmessage!({ data: { type: 'connect', port: worker } })
    worker.postMessage.mockImplementation((m: { type: string; sequence: number; generation: number }) => {
      if (m.type !== 'block') return
      const due = Math.max(quantum, lastDue) + (m.sequence === 80 ? 7 : 2)
      lastDue = due
      jobs.push({ due, data: { type: 'block', sequence: m.sequence, generation: m.generation,
        startSample: m.sequence * 480 - 304, samples: new Float32Array(480).fill(.01) } })
    })
    for (; quantum < 800; quantum++) {
      while (jobs.length && jobs[0].due <= quantum) worker.onmessage!({ data: jobs.shift()!.data })
      p.process([[input]], [[out]])
    }
    const stats = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'stats').map(([m]) => m)
    expect(stats.every(s => s.playbackDelaySamples === 1872)).toBe(true)
    expect(stats.at(-1).underrunSamples).toBe(0)
    expect(stats.at(-1).bypassSamples).toBe(0)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })
})
