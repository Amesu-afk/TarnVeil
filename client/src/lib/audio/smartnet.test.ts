import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('./workletLoader', () => ({ workletBlobUrl: async () => 'blob:test', waitForWorkletReady: async () => true }))
vi.mock('../net/api', () => ({ appOrigin: () => 'http://localhost' }))

class TestNode extends EventTarget {
  static options: AudioWorkletNodeOptions[] = []
  constructor(_context?: unknown, _name?: string, options: AudioWorkletNodeOptions = {}) { super(); TestNode.options.push(options) }
  port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (data: { type: string }) => { if (data.type === 'connect') queueMicrotask(() => this.message('channel-ready')) },
  }
  disconnect = vi.fn()
  message(type: string) { this.port.onmessage?.({ data: { type } }) }
}
class TestWorker extends EventTarget {
  static instances: TestWorker[] = []
  messages: { type: string; quietProtection?: string }[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  terminate = vi.fn()
  constructor() { super(); TestWorker.instances.push(this) }
  postMessage(data: { type: string; quietProtection?: string }) { this.messages.push(data); queueMicrotask(() => this.onmessage?.({ data: { type: data.type === 'init' ? 'ready' : data.type === 'connect' ? 'channel-ready' : data.type === 'disconnect' ? 'disconnected' : 'reset' } })) }
}
const context = () => ({ state: 'running', get currentTime() { return performance.now() / 1000 }, sampleRate: 48000, audioWorklet: { addModule: async () => {} } })
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
  TestWorker.instances = []
  TestNode.options = []
  vi.stubGlobal('window', { location: { origin: 'http://localhost' } })
  vi.stubGlobal('AudioWorkletNode', TestNode)
  vi.stubGlobal('Worker', TestWorker)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('SmartNet runtime liveness and cleanup', () => {
  it('selects the accepted pause protection in ordinary Smart mode', async () => {
    const { smartNetOptionsForAudioProcessing, SMARTNET_MODEL } = await import('./smartnet')
    expect(SMARTNET_MODEL).toBe('smartnet-v54-clicks-v1')
    expect(smartNetOptionsForAudioProcessing({ noiseSuppression: 'smartnet' })).toEqual({ quietProtection: 'protect12-bounded-v1', pauseSuppression: true })
  })
  it('keeps the deep pause profile behind its QA flag', async () => {
    const { smartNetOptionsForAudioProcessing } = await import('./smartnet')
    const key = '__TARNVEIL_PAUSE_GATE_DEEP__'
    const scope = globalThis as Record<string, unknown>
    expect(smartNetOptionsForAudioProcessing({ noiseSuppression: 'smartnet' })).not.toHaveProperty('pauseFloorDb')
    scope[key] = true
    try {
      expect(smartNetOptionsForAudioProcessing({ noiseSuppression: 'smartnet' })).toMatchObject({
        quietProtection: 'protect12-bounded-v1', pauseSuppression: true,
        pauseFloorDb: 24, pauseLowShelfDb: 0, pauseLowShelfHz: 500, pauseAfterFrames: 6,
      })
      expect(smartNetOptionsForAudioProcessing({ noiseSuppression: 'deep' })).toEqual({})
    } finally {
      delete scope[key]
    }
  })
  it('does not block node creation on the optional VAD worker', async () => {
    const { createSmartNetNode } = await import('./smartnet')
    const smart = await createSmartNetNode(context() as unknown as BaseAudioContext, { pauseSuppression: true })
    expect(smart).not.toBeNull()
    const stats = vi.fn()
    smart!.onStats(stats)
    expect(stats).toHaveBeenCalledWith(expect.objectContaining({
      pauseSuppression: 'active', vad: 'initializing',
    }))
    smart!.dispose()
  })
  it('keeps the pause gate active when only VAD is unavailable', async () => {
    const { createSmartNetNode } = await import('./smartnet')
    const smart = await createSmartNetNode(context() as unknown as BaseAudioContext, { pauseSuppression: true })
    const stats = vi.fn(); smart!.onStats(stats)
    const node = smart!.node as unknown as TestNode
    node.port.onmessage!({ data: { type: 'stats', pauseGate: { failure: null, vadState: 'unavailable', vadFailure: 'vad-timeout' } } })
    expect(stats).toHaveBeenLastCalledWith(expect.objectContaining({ pauseSuppression: 'active' }))
    node.port.onmessage!({ data: { type: 'stats', pauseGate: { failure: 'nn-sequence' } } })
    expect(stats).toHaveBeenLastCalledWith(expect.objectContaining({ pauseSuppression: 'unavailable' }))
    node.port.onmessage!({ data: { type: 'stats', pauseGate: { failure: null } } })
    expect(stats).toHaveBeenLastCalledWith(expect.objectContaining({ pauseSuppression: 'active' }))
    smart!.dispose()
  })
  it('does not reuse a parking Worker before its old audio channel is closed', async () => {
    const postMessage = TestWorker.prototype.postMessage
    vi.spyOn(TestWorker.prototype, 'postMessage').mockImplementation(function (this: TestWorker, data) {
      if (data.type === 'disconnect') { this.messages.push(data); return }
      postMessage.call(this, data)
    })
    const { createSmartNetNode } = await import('./smartnet')
    const ctx = context() as unknown as BaseAudioContext
    const first = await createSmartNetNode(ctx)
    const oldWorker = TestWorker.instances[0]
    first!.dispose()
    const next = await createSmartNetNode(ctx)
    const failed = vi.fn()
    next!.onFailure(failed)
    oldWorker.onmessage?.({ data: { type: 'runtime-failure', reason: 'overrun' } })
    expect(TestWorker.instances).toHaveLength(2)
    expect(failed).not.toHaveBeenCalled()
    expect(oldWorker.messages.some(m => m.type === 'disconnect')).toBe(true)
    oldWorker.onmessage?.({ data: { type: 'disconnected' } })
    next!.dispose()
  })
  it('reaps a parking Worker that never acknowledges disconnection', async () => {
    const postMessage = TestWorker.prototype.postMessage
    vi.spyOn(TestWorker.prototype, 'postMessage').mockImplementation(function (this: TestWorker, data) {
      if (data.type === 'disconnect') return
      postMessage.call(this, data)
    })
    const { createSmartNetNode } = await import('./smartnet')
    const smart = await createSmartNetNode(context() as unknown as BaseAudioContext)
    smart!.dispose()
    await vi.advanceTimersByTimeAsync(5_001)
    expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce()
  })
  it.each(['off', 'browser', 'deep'] as const)('does not select a Smart profile for %s', async noiseSuppression => {
    const { smartNetOptionsForAudioProcessing } = await import('./smartnet')
    expect(smartNetOptionsForAudioProcessing({ noiseSuppression })).toEqual({})
  })
  it.each(['protect12-v1','protect12-bounded-v1'] as const)('clears %s when a pooled Worker returns to a diagnostic baseline', async profile => {
    const {createSmartNetNode}=await import('./smartnet'),ctx=context() as unknown as BaseAudioContext
    const candidate=await createSmartNetNode(ctx,{quietProtection:profile})
    const worker=TestWorker.instances[0]
    expect(worker.messages.filter(x=>['init','connect'].includes(x.type)).every(x=>x.quietProtection===profile)).toBe(true)
    candidate!.dispose()
    await Promise.resolve()
    const normal=await createSmartNetNode(ctx)
    expect(TestWorker.instances).toHaveLength(1)
    expect(worker.messages.filter(x=>x.type==='connect').at(-1)?.quietProtection).toBeUndefined()
    normal!.dispose()
  })
  it.each(['protect12-v1','protect12-bounded-v1'] as const)('enables %s on a baseline Worker reused by a protected call', async profile => {
    const {createSmartNetNode}=await import('./smartnet'),ctx=context() as unknown as BaseAudioContext
    const normal=await createSmartNetNode(ctx)
    const worker=TestWorker.instances[0]
    expect(worker.messages.find(x=>x.type==='init')?.quietProtection).toBeUndefined()
    normal!.dispose()
    await Promise.resolve()
    const candidate=await createSmartNetNode(ctx,{quietProtection:profile})
    expect(TestWorker.instances).toHaveLength(1)
    expect(worker.messages.filter(x=>x.type==='connect').at(-1)?.quietProtection).toBe(profile)
    candidate!.dispose()
  })
  it('closes the native capability when the worklet channel cannot finish connecting', async () => {
    const bridgeModule=await import('./smartnetNativeBridge'),dispose=vi.fn()
    vi.spyOn(bridgeModule,'createNativeSmartNetBridge').mockResolvedValue({endpoint:{transport:'fetch',url:'http://smartnet.localhost/session/0123456789abcdef0123456789abcdef'},dispose})
    vi.spyOn(TestWorker.prototype,'postMessage').mockImplementation(function(this:TestWorker,data){
      if(data.type==='init')queueMicrotask(()=>this.onmessage?.({data:{type:'ready'}}))
    })
    const {createSmartNetNode}=await import('./smartnet')
    const pending=createSmartNetNode(context() as unknown as BaseAudioContext)
    await vi.advanceTimersByTimeAsync(5_001)
    expect(await pending).toBeNull()
    expect(dispose).toHaveBeenCalledOnce()
    expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce()
  })
  it('requests explicit mono input and retains a live aligned bypass after a model failure', async () => {
    const { createSmartNetNode } = await import('./smartnet')
    const smart = await createSmartNetNode(context() as unknown as BaseAudioContext)
    expect(TestNode.options[0]).toEqual(expect.objectContaining({ channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] }))
    const node = smart!.node as unknown as TestNode, failed = vi.fn()
    smart!.onFailure(failed)
    node.port.onmessage!({ data: { type: 'stats', playbackDelaySamples: 1072, processedSamples: 1024,
      underrunSamples: 32, bypassSamples: 0, sourceOriginFrame: 48000 } })
    TestWorker.instances[0].onmessage!({ data: { type: 'runtime-failure', reason: 'inference' } })
    expect(smart!.bypass()).toBe(true)
    expect(smart!.playbackDelaySamples()).toBe(1072)
    const stats = vi.fn(); smart!.onStats(stats)
    expect(stats).toHaveBeenCalledWith(expect.objectContaining({ playbackDelaySamples: 1072, processedSamples: 1024,
      underrunSamples: 32, bypassSamples: 0, sourceOriginFrame: 48000 }))
    node.dispatchEvent(new Event('processorerror'))
    expect(smart!.bypass()).toBe(false)
    expect(failed).toHaveBeenCalledTimes(2)
    smart!.dispose()
  })
  it.each(['processorerror', 'worker-error', 'stall'])('notifies once after %s and discards the failed Worker for retry', async (reason) => {
    const { createSmartNetNode } = await import('./smartnet')
    const ctx = context(), smart = await createSmartNetNode(ctx as unknown as BaseAudioContext)
    expect(smart).not.toBeNull()
    const failed = vi.fn(), node = smart!.node as unknown as TestNode, worker = TestWorker.instances[0]
    smart!.onFailure(failed)
    if (reason === 'processorerror') node.dispatchEvent(new Event('processorerror'))
    else if (reason === 'worker-error') worker.dispatchEvent(new Event('error'))
    else await vi.advanceTimersByTimeAsync(2_001)
    node.message('runtime-failure')
    expect(failed).toHaveBeenCalledOnce()
    smart!.dispose(); smart!.dispose()
    expect(worker.terminate).toHaveBeenCalledOnce()
    const retry = await createSmartNetNode(ctx as unknown as BaseAudioContext)
    expect(TestWorker.instances).toHaveLength(2)
    retry!.dispose()
  })
  it('allows silence, mute, context suspension and queued heartbeats after a delayed timer', async () => {
    const { createSmartNetNode } = await import('./smartnet')
    const ctx = context(), smart = await createSmartNetNode(ctx as unknown as BaseAudioContext), node = smart!.node as unknown as TestNode, failed = vi.fn()
    const unsubscribe = smart!.onFailure(failed)
    for (let i=0;i<8;i++) { node.message('frame'); await vi.advanceTimersByTimeAsync(500) }
    ctx.state='suspended'; await vi.advanceTimersByTimeAsync(4_000)
    ctx.state='running'; node.message('frame')
    let now=performance.now(); vi.spyOn(performance,'now').mockImplementation(()=>now)
    now+=4_000; await vi.advanceTimersByTimeAsync(500)
    node.message('frame'); now+=500; await vi.advanceTimersByTimeAsync(500)
    expect(failed).not.toHaveBeenCalled()
    unsubscribe(); now+=4_000; await vi.advanceTimersByTimeAsync(4_000)
    expect(failed).not.toHaveBeenCalled()
    smart!.dispose()
    expect(TestWorker.instances[0].terminate).not.toHaveBeenCalled()
  })
  it('keeps a running-context clock stall recoverable and still detects a stopped processor after the clock resumes', async () => {
    const { createSmartNetNode } = await import('./smartnet'), ctx = context()
    const audioTime = vi.spyOn(ctx, 'currentTime', 'get').mockReturnValue(0)
    const smart = await createSmartNetNode(ctx as unknown as BaseAudioContext), failed = vi.fn()
    smart!.onFailure(failed)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(ctx.state).toBe('running')
    expect(failed).not.toHaveBeenCalled()
    expect(smart!.bypass()).toBe(true)
    audioTime.mockImplementation(() => performance.now() / 1000)
    const node = smart!.node as unknown as TestNode
    node.message('frame')
    await vi.advanceTimersByTimeAsync(1_000)
    node.message('frame')
    expect(failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_001)
    expect(failed).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledWith('inference')
    expect(smart!.bypass()).toBe(false)
    smart!.dispose()
  })

  it('does not notify an unsubscribed listener after a known failure and removes watchdog on disposal', async () => {
    const { createSmartNetNode } = await import('./smartnet')
    const smart = await createSmartNetNode(context() as unknown as BaseAudioContext), node = smart!.node as unknown as TestNode
    node.dispatchEvent(new Event('processorerror'))
    const removed = vi.fn(), late = vi.fn()
    smart!.onFailure(removed)(); smart!.onFailure(late)
    await Promise.resolve()
    expect(removed).not.toHaveBeenCalled(); expect(late).toHaveBeenCalledOnce()
    smart!.dispose(); await vi.advanceTimersByTimeAsync(3_000)
    expect(smart!.onFailure(removed)).toBeTypeOf('function')
    expect(removed).not.toHaveBeenCalled()
  })
})
