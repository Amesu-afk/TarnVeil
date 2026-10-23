import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectSmartNetPauseWorker } from './smartnetPauseRuntime'

class Port extends EventTarget {
  sent: { type: string }[] = []
  ack = true
  start() {}
  postMessage(data: { type: string }) {
    this.sent.push(data)
    if (this.ack && data.type === 'vad-connect') queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { type: 'vad-channel-ready' } })))
  }
}
class Classifier {
  static instances: Classifier[] = []
  static initialize = true
  static connect = true
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  terminate = vi.fn()
  messages: { type: string; modelUrl?: string }[] = []
  constructor() { Classifier.instances.push(this) }
  postMessage(data: { type: string; modelUrl?: string }) {
    this.messages.push(data)
    const type = data.type === 'init' && Classifier.initialize ? 'ready' : data.type === 'connect' && Classifier.connect ? 'channel-ready' : null
    if (type) queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { type } })))
  }
}
beforeEach(() => {
  vi.useFakeTimers(); Classifier.instances = []; Classifier.initialize = true; Classifier.connect = true
  vi.stubGlobal('Worker', Classifier)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('SmartNet per-call classifier lifecycle', () => {
  it('requires both channels, uses the pinned model and disposes its own worker once', async () => {
    const port = new Port(), status = vi.fn()
    const handle = await connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    const worker = Classifier.instances[0]
    expect(worker.messages[0].modelUrl).toBe('https://tarnveil.ru/smartnet/silero-vad-60b7ffa.onnx')
    expect(status.mock.calls.map(([s]) => s)).toEqual(['initializing', 'active'])
    worker.onerror!()
    expect(status).toHaveBeenLastCalledWith('unavailable')
    expect(port.sent.at(-1)?.type).toBe('PAUSE_DISABLE')
    handle.dispose(); handle.dispose()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
  it.each(['init','worker-channel','worklet-channel'])('keeps the main audio node alive if %s times out', async failure => {
    Classifier.initialize = failure !== 'init'; Classifier.connect = failure !== 'worker-channel'
    const port = new Port(), status = vi.fn()
    port.ack = failure !== 'worklet-channel'
    const pending = connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    await vi.advanceTimersByTimeAsync(10_001)
    const handle = await pending
    expect(status).toHaveBeenLastCalledWith('unavailable')
    expect(status.mock.calls.some(([s]) => s === 'active')).toBe(false)
    expect(port.sent.at(-1)?.type).toBe('PAUSE_DISABLE')
    handle.dispose()
    expect(Classifier.instances[0].terminate).toHaveBeenCalledOnce()
  })
})
