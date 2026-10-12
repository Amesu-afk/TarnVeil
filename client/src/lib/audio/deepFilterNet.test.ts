import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const core = vi.hoisted(() => ({ initialize: vi.fn(async () => {}), createAudioWorkletNode: vi.fn() }))
vi.mock('./vendor/deepfilternet3', () => ({ DeepFilterNet3Core: class {
  initialize = core.initialize
  createAudioWorkletNode = core.createAudioWorkletNode
} }))
vi.mock('../net/api', () => ({ appOrigin: () => 'http://localhost' }))

class TestNode extends EventTarget {
  port = Object.assign(new EventTarget(), { start: vi.fn(), postMessage: vi.fn() })
  disconnect = vi.fn()
  message(type: string) { this.port.dispatchEvent(new MessageEvent('message', { data: { type } })) }
}
const context = () => ({ sampleRate: 48000, audioWorklet: {} }) as BaseAudioContext

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('AudioWorkletNode', TestNode)
  core.initialize.mockClear()
  core.createAudioWorkletNode.mockReset().mockImplementation(async () => {
    const node = new TestNode()
    setTimeout(() => node.message('ready'), 0)
    return node
  })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('DeepFilter runtime recovery', () => {
  it('shares an in-flight initialization and reuses the healthy node', async () => {
    const { createDeepFilterNode } = await import('./deepFilterNet')
    const ctx = context()
    const [a, b] = await Promise.all([createDeepFilterNode(ctx), createDeepFilterNode(ctx)])
    expect(a).not.toBeNull()
    expect(b).toBe(a)
    expect(await createDeepFilterNode(ctx)).toBe(a)
    expect(core.createAudioWorkletNode).toHaveBeenCalledOnce()
  })

  it.each(['processorerror', 'runtime-failure'])('invalidates a failed node after %s and notifies once', async (reason) => {
    const { createDeepFilterNode, onDeepFilterFailure } = await import('./deepFilterNet')
    const ctx = context(), node = await createDeepFilterNode(ctx)
    const testNode = node as unknown as TestNode
    const listener = vi.fn(), removed = vi.fn()
    onDeepFilterFailure(node!, listener)
    onDeepFilterFailure(node!, removed)()
    if (reason === 'processorerror') testNode.dispatchEvent(new Event(reason))
    else testNode.message(reason)
    testNode.dispatchEvent(new Event('processorerror'))
    testNode.message('runtime-failure')
    expect(listener).toHaveBeenCalledOnce()
    expect(removed).not.toHaveBeenCalled()
    const replacement = await createDeepFilterNode(ctx)
    expect(replacement).not.toBe(node)
    expect(core.createAudioWorkletNode).toHaveBeenCalledTimes(2)
    const late = vi.fn()
    onDeepFilterFailure(node!, late)
    expect(late).toHaveBeenCalledOnce()
  })

  it('does not cache a node that fails before ready', async () => {
    core.createAudioWorkletNode.mockImplementationOnce(async () => {
      const node = new TestNode()
      setTimeout(() => node.dispatchEvent(new Event('processorerror')), 0)
      return node
    })
    const { createDeepFilterNode } = await import('./deepFilterNet')
    const ctx = context()
    expect(await createDeepFilterNode(ctx)).toBeNull()
    expect(await createDeepFilterNode(ctx)).not.toBeNull()
    expect(core.createAudioWorkletNode).toHaveBeenCalledTimes(2)
  })

  it('detects a stalled active processor, while allowing silence, suspension and unsubscribe', async () => {
    const { createDeepFilterNode, onDeepFilterFailure } = await import('./deepFilterNet')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const ctx = { sampleRate: 48000, audioWorklet: {}, state: 'running' }
    const pending = createDeepFilterNode(ctx as unknown as BaseAudioContext)
    await vi.advanceTimersByTimeAsync(1)
    const node = await pending, testNode = node as unknown as TestNode, failed = vi.fn()
    const unsubscribe = onDeepFilterFailure(node!, failed)
    for (let i = 0; i < 8; i++) {
      testNode.message('frame')
      await vi.advanceTimersByTimeAsync(500)
    }
    ctx.state = 'suspended'
    await vi.advanceTimersByTimeAsync(4_000)
    expect(failed).not.toHaveBeenCalled()
    ctx.state = 'running'
    testNode.message('frame')
    unsubscribe()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(failed).not.toHaveBeenCalled()
    onDeepFilterFailure(node!, failed)
    await vi.advanceTimersByTimeAsync(2_001)
    expect(failed).toHaveBeenCalledOnce()
  })

  it('allows queued heartbeats to drain after a stalled main thread', async () => {
    const { createDeepFilterNode, onDeepFilterFailure } = await import('./deepFilterNet')
    const node = await createDeepFilterNode(context())
    vi.useFakeTimers()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const failed = vi.fn(), ctx = context()
    Object.assign(ctx, { state: 'running' })
    // Use a running context for a fresh cached node, so the watchdog is active.
    vi.useRealTimers()
    const active = await createDeepFilterNode(ctx)
    vi.useFakeTimers()
    const unsubscribe = onDeepFilterFailure(active!, failed)
    now = 4_000
    await vi.advanceTimersByTimeAsync(500)
    expect(failed).not.toHaveBeenCalled()
    ;(active as unknown as TestNode).message('frame')
    now = 4_500
    await vi.advanceTimersByTimeAsync(500)
    expect(failed).not.toHaveBeenCalled()
    unsubscribe()
    expect(node).not.toBeNull()
  })
})
