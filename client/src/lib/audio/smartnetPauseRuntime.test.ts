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
  static answerPing = false
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  terminate = vi.fn()
  messages: { type: string; modelUrl?: string }[] = []
  constructor() { Classifier.instances.push(this) }
  postMessage(data: { type: string; modelUrl?: string }) {
    this.messages.push(data)
    if (data.type === 'ping' && Classifier.answerPing) {
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { type: 'pong' } })))
      return
    }
    const type = data.type === 'init' && Classifier.initialize ? 'ready' : data.type === 'connect' && Classifier.connect ? 'channel-ready' : null
    if (type) queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { type } })))
  }
}
beforeEach(() => {
  vi.useFakeTimers(); Classifier.instances = []; Classifier.initialize = true; Classifier.connect = true; Classifier.answerPing = false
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
    expect(port.sent.at(-1)?.type).toBe('VAD_DISABLE')
    handle.dispose(); handle.dispose()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
  it.each(['init','worker-channel','worklet-channel'])('keeps the main audio node alive if %s times out', async failure => {
    Classifier.initialize = failure !== 'init'; Classifier.connect = failure !== 'worker-channel'
    const port = new Port(), status = vi.fn()
    port.ack = failure !== 'worklet-channel'
    const pending = connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    // One bounded retry: first attempt 10 s, 250 ms delay, second 10 s.
    await vi.advanceTimersByTimeAsync(20_500)
    const handle = await pending
    expect(status).toHaveBeenLastCalledWith('unavailable')
    expect(status.mock.calls.some(([s]) => s === 'active')).toBe(false)
    expect(port.sent.at(-1)?.type).toBe('VAD_DISABLE')
    handle.dispose()
    expect(Classifier.instances[0].terminate).toHaveBeenCalledOnce()
  })
  it('reconnects once in place after a live VAD worker dies', async () => {
    const port = new Port(), status = vi.fn()
    const handle = await connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    const first = Classifier.instances[0]
    expect(status).toHaveBeenLastCalledWith('active')
    first.onerror!()
    expect(status).toHaveBeenLastCalledWith('unavailable')
    expect(port.sent.some(m => m.type === 'VAD_DISABLE')).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(Classifier.instances).toHaveLength(2)
    expect(status).toHaveBeenLastCalledWith('active')
    expect(first.terminate).toHaveBeenCalledOnce()
    handle.dispose()
  })
  it('degrades and retries when a live VAD worker stops answering pings', async () => {
    const port = new Port(), status = vi.fn()
    const handle = await connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    expect(status).toHaveBeenLastCalledWith('active')
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(status).toHaveBeenLastCalledWith('unavailable')
    expect(port.sent.some(m => m.type === 'VAD_DISABLE')).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(status).toHaveBeenLastCalledWith('active')
    handle.dispose()
  })
  it('keeps an answering VAD worker active across watchdog pings', async () => {
    Classifier.answerPing = true
    const port = new Port(), status = vi.fn()
    const handle = await connectSmartNetPauseWorker({ port } as unknown as AudioWorkletNode, 'https://tarnveil.ru', status)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(status).toHaveBeenLastCalledWith('active')
    expect(Classifier.instances).toHaveLength(1)
    expect(Classifier.instances[0].terminate).not.toHaveBeenCalled()
    handle.dispose()
  })
})
