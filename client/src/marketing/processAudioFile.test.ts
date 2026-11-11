import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../lib/audio/smartnet', () => ({ SMARTNET_MODEL: 'smartnet-v54-clicks-v1' }))
import { processAudioFile } from './processAudioFile'

let badSequence = false
let stalled = false
let terminated = 0
class FakeWorker {
  onmessage: ((event: { data: Record<string, unknown> }) => void) | null = null
  port?: MessagePort
  addEventListener() {}
  removeEventListener() {}
  terminate() { terminated++; this.port?.close() }
  postMessage(data: { type: string; port?: MessagePort }) {
    if (data.type === 'init' && !stalled) queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } }))
    if (data.type === 'connect') {
      this.port = data.port!
      this.port.onmessage = event => {
        const sequence = event.data.sequence
        const startSample = sequence * 480 - 304
        const samples = Float32Array.from({ length: 480 }, (_, i) => startSample + i + 1)
        this.port!.postMessage({ type: 'block', sequence: sequence + (badSequence ? 1 : 0), startSample, samples })
      }
      this.port.start()
      queueMicrotask(() => this.onmessage?.({ data: { type: 'channel-ready' } }))
    }
  }
}
beforeEach(() => { vi.stubGlobal('location', new URL('http://localhost:5173')) })
afterEach(() => { badSequence = false; stalled = false; terminated = 0; vi.unstubAllGlobals() })
describe('timestamped file comparison', () => {
  it('removes negative-time output and flushes the complete final partial hop', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const progress = vi.fn()
    const result = await processAudioFile(new Float32Array(1093), new AbortController().signal, progress)
    expect(result.length).toBe(1093)
    expect(result[0]).toBe(1)
    expect(result[1092]).toBe(1093)
    expect(progress).toHaveBeenLastCalledWith(1)
    expect(terminated).toBe(1)
  })
  it('rejects a mismatched block instead of presenting incorrect audio', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    badSequence = true
    await expect(processAudioFile(new Float32Array(960), new AbortController().signal, vi.fn())).rejects.toThrow('INVALID_OUTPUT')
    expect(terminated).toBe(1)
  })
  it('cancels a model download and terminates its worker', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    stalled = true
    const controller = new AbortController()
    const task = processAudioFile(new Float32Array(960), controller.signal, vi.fn())
    controller.abort()
    await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    expect(terminated).toBe(1)
  })
})
