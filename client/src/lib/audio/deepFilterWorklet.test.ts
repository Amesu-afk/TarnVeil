import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('./vendor/deepfilternet3.js', import.meta.url), 'utf8')
const worklet = new Function(source.slice(0, source.indexOf('class DeepFilterNet3Core')) + '\nreturn workletCode;')() as string
interface Processor {
  port: { postMessage: ReturnType<typeof vi.fn> }
  bypass: boolean
  process(input: Float32Array[][], output: Float32Array[][]): boolean
}
function processor(infer: (input: Float32Array) => Float32Array): Processor {
  let ctor: new (options: unknown) => Processor
  const body = worklet.slice(worklet.indexOf('class DeepFilterAudioProcessor'), worklet.lastIndexOf('})();'))
  new Function('AudioWorkletProcessor', 'initSync', 'df_create', 'df_get_frame_length', 'df_process_frame', 'df_set_atten_lim', 'WorkletMessageTypes', 'registerProcessor', body)(
    class { port = { postMessage: vi.fn() } }, () => {}, () => 1, () => 480,
    (_handle: number, input: Float32Array) => infer(input), () => {}, {},
    (_name: string, value: typeof ctor) => { ctor = value },
  )
  return new ctor!({ processorOptions: { modelBytes: new Uint8Array(), wasmModule: {}, suppressionLevel: 95 } })
}

describe('actual vendored DeepFilter processing patches', () => {
  it.each(['throws', 'nonfinite', 'wrong-size'])('opens passthrough and signals %s inference failure once', failure => {
    const node = processor(input => {
      if (failure === 'throws') throw Error('injected WASM failure')
      return failure === 'nonfinite' ? new Float32Array(input.length).fill(NaN) : new Float32Array(10)
    })
    const input = new Float32Array(128).fill(.02), output = new Float32Array(128)
    for (let i = 0; i < 100; i++) expect(node.process([[input]], [[output]])).toBe(true)
    expect(node.bypass).toBe(true)
    expect(output).toEqual(input)
    expect(node.port.postMessage.mock.calls.filter(([m]) => m.type === 'runtime-failure')).toHaveLength(1)
  })
  it('keeps ticking on a healthy silent input without reporting a failure', () => {
    const node = processor(input => new Float32Array(input))
    const input = new Float32Array(128), output = new Float32Array(128)
    for (let i = 0; i < 300; i++) node.process([[input]], [[output]])
    expect(output.every(Number.isFinite)).toBe(true)
    expect(node.port.postMessage.mock.calls.filter(([m]) => m.type === 'frame')).toHaveLength(3)
    expect(node.port.postMessage.mock.calls.some(([m]) => m.type === 'runtime-failure')).toBe(false)
  })
})
