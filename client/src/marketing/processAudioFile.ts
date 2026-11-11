import { SMARTNET_MODEL } from '../lib/audio/smartnet'
import { SMARTNET_HOP, SMARTNET_SUBFRAME_DELAY } from '../lib/audio/smartnetDsp'

// Sequential file inference reuses the production worker and its timestamped
// output. It does not pretend to measure real-time call performance.
export async function processAudioFile(input: Float32Array, signal: AbortSignal, progress: (value: number) => void): Promise<Float32Array> {
  const worker = new Worker(new URL('../lib/audio/smartnetWorker.ts', import.meta.url), { type: 'module' })
  const channel = new MessageChannel()
  const output = new Float32Array(input.length)
  const blocks = Math.ceil(input.length / SMARTNET_HOP) + 4
  let coveredUntil = 0
  let rejectPending: ((reason: Error) => void) | undefined
  const abort = () => rejectPending?.(new DOMException('Cancelled', 'AbortError'))
  const fail = () => rejectPending?.(new Error('PROCESSING_FAILED'))
  signal.addEventListener('abort', abort)
  worker.addEventListener('error', fail)
  try {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('MODEL_TIMEOUT')), 60_000)
      const finish = (error?: Error) => {
        clearTimeout(timer)
        worker.onmessage = null
        rejectPending = undefined
        if (error) reject(error)
        else resolve()
      }
      rejectPending = finish
      worker.onmessage = event => {
        if (event.data.type === 'error') finish(new Error('MODEL_FAILED'))
        if (event.data.type === 'ready') {
          worker.postMessage({ type: 'connect', port: channel.port2, quietProtection: 'protect12-bounded-v1' }, [channel.port2])
        }
        if (event.data.type === 'channel-ready') finish()
      }
      worker.postMessage({ type: 'init', modelUrl: `${location.origin}/smartnet/${SMARTNET_MODEL}.onnx`, ortBase: `${location.origin}/gtcrn/ort/`, quietProtection: 'protect12-bounded-v1' })
    })
    for (let sequence = 0; sequence < blocks; sequence++) {
      signal.throwIfAborted()
      const samples = new Float32Array(SMARTNET_HOP)
      samples.set(input.subarray(sequence * SMARTNET_HOP, (sequence + 1) * SMARTNET_HOP))
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('PROCESSING_TIMEOUT')), 15_000)
        const finish = (error?: Error) => {
          clearTimeout(timer)
          rejectPending = undefined
          if (error) reject(error)
          else resolve()
        }
        rejectPending = finish
        worker.onmessage = event => {
          if (event.data.type === 'runtime-failure' || event.data.type === 'error') finish(new Error('PROCESSING_FAILED'))
        }
        channel.port1.onmessage = event => {
          const result = event.data
          if (result.type !== 'block') return
          if (result.sequence !== sequence || !(result.samples instanceof Float32Array) || result.samples.length !== SMARTNET_HOP
            || result.startSample !== sequence * SMARTNET_HOP - SMARTNET_SUBFRAME_DELAY || !result.samples.every(Number.isFinite)) {
            finish(new Error('INVALID_OUTPUT'))
            return
          }
          coveredUntil = Math.max(coveredUntil, result.startSample + result.samples.length)
          for (let i = 0; i < result.samples.length; i++) {
            const index = result.startSample + i
            if (index >= 0 && index < output.length) output[index] = result.samples[i]
          }
          finish()
        }
        channel.port1.postMessage({ type: 'block', generation: 0, sequence, samples }, [samples.buffer])
      })
      progress((sequence + 1) / blocks)
    }
    if (coveredUntil < input.length) throw new Error('INCOMPLETE_OUTPUT')
    return output
  } finally {
    signal.removeEventListener('abort', abort)
    worker.removeEventListener('error', fail)
    channel.port1.close()
    channel.port2.close()
    worker.terminate()
  }
}
