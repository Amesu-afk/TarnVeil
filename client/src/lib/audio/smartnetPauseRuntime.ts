export const SMARTNET_VAD_MODEL = 'silero-vad-60b7ffa'
export type SmartNetPauseState = 'initializing' | 'active' | 'unavailable'

/** Own the optional classifier for exactly one microphone node, never the idle pool. */
export async function connectSmartNetPauseWorker(
  node: AudioWorkletNode, origin: string, onState: (state: SmartNetPauseState) => void,
): Promise<{ dispose(): void }> {
  let worker: Worker | null = null
  let disposed = false, settled = false, workerReady = false, workletReady = false
  let finish: (ready: boolean) => void = () => {}
  let channel: MessageChannel | null = null
  const fail = () => {
    if (disposed) return
    node.port.postMessage({ type: 'PAUSE_DISABLE' })
    onState('unavailable'); worker?.terminate(); worker = null; finish(false)
  }
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type === 'vad-channel-ready') {
      workletReady = true
      if (workerReady) finish(true)
    }
  }
  onState('initializing')
  const ready = new Promise<boolean>(resolve => {
    const timer = setTimeout(fail, 10_000)
    finish = value => {
      if (settled) return
      settled = true; clearTimeout(timer); resolve(value)
    }
  })
  try {
    node.port.addEventListener('message', onMessage)
    node.port.start()
    worker = new Worker(new URL('./smartnetVadWorker.ts', import.meta.url), { type: 'module' })
    worker.onerror = fail
    worker.onmessage = (event: MessageEvent) => {
      if (disposed) return
      const type = event.data?.type
      if (type === 'ready' && !channel) {
        channel = new MessageChannel()
        worker?.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1])
        node.port.postMessage({ type: 'vad-connect', port: channel.port2 }, [channel.port2])
      } else if (type === 'channel-ready') {
        workerReady = true
        if (workletReady) finish(true)
      } else if (type === 'failure' || type === 'error') fail()
    }
    worker.postMessage({ type: 'init', modelUrl: `${origin}/smartnet/${SMARTNET_VAD_MODEL}.onnx`, ortBase: `${origin}/gtcrn/ort/` })
  } catch { fail() }
  if (await ready && worker) onState('active')
  node.port.removeEventListener('message', onMessage)
  return { dispose() {
    if (disposed) return
    disposed = true; finish(false)
    worker?.terminate(); worker = null
    channel?.port1.close(); channel?.port2.close(); channel = null
  } }
}
