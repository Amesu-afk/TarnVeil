export const SMARTNET_VAD_MODEL = 'silero-vad-60b7ffa'
export type SmartNetPauseState = 'initializing' | 'active' | 'unavailable'
const READY_TIMEOUT_MS = 10_000
const RETRY_DELAY_MS = 250
const WATCHDOG_INTERVAL_MS = 2_000
const WATCHDOG_TIMEOUT_MS = 1_000

/**
 * Own the optional Silero classifier for exactly one microphone node.
 *
 * The pause gate works on SmartNet's own speech head without VAD, so this
 * worker is an enhancement, never a dependency. One in-place retry restores it
 * without recreating the microphone or the main SmartNet worker; if that also
 * fails the worklet keeps attenuating with the model head alone.
 */
export async function connectSmartNetPauseWorker(
  node: AudioWorkletNode, origin: string, onState: (state: SmartNetPauseState) => void,
): Promise<{ dispose(): void }> {
  let worker: Worker | null = null
  let channel: MessageChannel | null = null
  let disposed = false
  let settled = false
  let workerReady = false
  let workletReady = false
  let attemptActive = false
  let active = false
  let attemptsLeft = 1
  let resolveReady: (ready: boolean) => void = () => {}
  let readyTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogTimer: ReturnType<typeof setInterval> | null = null
  let pongTimer: ReturnType<typeof setTimeout> | null = null
  let pingId = 0

  const ready = new Promise<boolean>(resolve => { resolveReady = resolve })

  const clearAttemptTimers = () => {
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null }
    if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null }
    if (pongTimer) { clearTimeout(pongTimer); pongTimer = null }
  }
  const closeAttempt = () => {
    attemptActive = false
    active = false
    clearAttemptTimers()
    worker?.terminate(); worker = null
    channel?.port1.close(); channel?.port2.close(); channel = null
    workerReady = false; workletReady = false
  }
  const activate = () => {
    if (disposed || active) return
    active = true
    onState('active')
    if (!watchdogTimer) {
      watchdogTimer = setInterval(() => {
        if (disposed || !worker || !workerReady || pongTimer) return
        const id = ++pingId
        pongTimer = setTimeout(() => { pongTimer = null; fail() }, WATCHDOG_TIMEOUT_MS)
        worker.postMessage({ type: 'ping', id })
      }, WATCHDOG_INTERVAL_MS)
    }
  }
  const settle = (value: boolean) => {
    if (settled) return
    settled = true
    clearAttemptTimers()
    resolveReady(value)
  }
  const unavailable = () => {
    // The worklet keeps the gate on the SmartNet head; VAD only drops out.
    node.port.postMessage({ type: 'VAD_DISABLE' })
    onState('unavailable')
  }
  const fail = () => {
    if (disposed || !attemptActive) return
    const retry = attemptsLeft > 0
    if (retry) attemptsLeft--
    closeAttempt()
    unavailable()
    if (retry && !disposed) {
      retryTimer = setTimeout(start, RETRY_DELAY_MS)
    } else settle(false)
  }
  const start = () => {
    if (disposed || attemptActive) return
    attemptActive = true
    retryTimer = null
    readyTimer = setTimeout(fail, READY_TIMEOUT_MS)
    try {
      worker = new Worker(new URL('./smartnetVadWorker.ts', import.meta.url), { type: 'module' })
      worker.onerror = fail
      worker.onmessage = (event: MessageEvent) => {
        if (disposed || !attemptActive) return
        const type = event.data?.type
        if (type === 'ready' && !channel) {
          channel = new MessageChannel()
          worker?.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1])
          node.port.postMessage({ type: 'vad-connect', port: channel.port2 }, [channel.port2])
        } else if (type === 'channel-ready') {
          workerReady = true
          if (workletReady) { settle(true); activate() }
        } else if (type === 'pong') {
          if (pongTimer) { clearTimeout(pongTimer); pongTimer = null }
        } else if (type === 'failure' || type === 'error') fail()
      }
      worker.postMessage({ type: 'init', modelUrl: `${origin}/smartnet/${SMARTNET_VAD_MODEL}.onnx`, ortBase: `${origin}/gtcrn/ort/` })
    } catch { fail() }
  }
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type === 'vad-channel-ready') {
      workletReady = true
      if (workerReady) { settle(true); activate() }
    }
  }

  onState('initializing')
  node.port.addEventListener('message', onMessage)
  node.port.start()
  start()

  await ready
  return {
    dispose() {
      if (disposed) return
      disposed = true
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
      settle(false)
      closeAttempt()
      node.port.removeEventListener('message', onMessage)
    },
  }
}
