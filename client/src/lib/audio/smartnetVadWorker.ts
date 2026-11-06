/// <reference lib="webworker" />
// Generic Silero VAD, pinned to 60b7ffa243625ebdc1070275a29f18c87843786a.
// Only probabilities leave this worker. All microphone audio stays on-device.
import * as ort from 'onnxruntime-web/wasm'

interface Block { samples: Float32Array; sequence: number; generation: number }
let session: ort.InferenceSession | null = null
let port: MessagePort | null = null
let state: Float32Array<ArrayBufferLike> = new Float32Array(256)
let context = new Float32Array(64)
let generation = 0, epoch = 0, next = 0
let busy = false, failed = false, resyncing = false
const queue: Block[] = []
// About half a second of 32 ms classifier blocks. This absorbs GC and main
// thread scheduling bursts before the worker has to resynchronise.
const MAX_QUEUED_VAD_BLOCKS = 16

function reset(value: number): void {
  generation = value; epoch++; next = 0; failed = false; resyncing = false
  state = new Float32Array(256); context = new Float32Array(64); queue.length = 0
}
function fail(): void {
  if (failed) return
  failed = true; queue.length = 0
  port?.postMessage({ type: 'vad-failure', generation, reason: 'vad-inference' })
  self.postMessage({ type: 'failure' })
}
async function drain(): Promise<void> {
  if (busy) return
  busy = true
  try {
    while (queue.length && session && !failed) {
      const item = queue.shift()!, token = epoch
      try {
        const input = new Float32Array(576)
        input.set(context)
        // Frozen research input: decimate48k->16k, gain8 only for classification.
        for (let i = 0; i < 512; i++) input[64 + i] = Math.max(-1, Math.min(1, item.samples[i * 3] * 8))
        const result = await session.run({
          input: new ort.Tensor('float32', input, [1, 576]),
          state: new ort.Tensor('float32', state, [2, 1, 128]),
          sr: new ort.Tensor('int64', new BigInt64Array([16000n]), []),
        })
        if (token !== epoch || item.generation !== generation) continue
        const probability = Number(result[session.outputNames[0]].data[0])
        const updated = result[session.outputNames[1]].data
        if (!Number.isFinite(probability) || probability < 0 || probability > 1
          || !(updated instanceof Float32Array) || updated.length !== 256 || !updated.every(Number.isFinite)) throw Error('Invalid VAD output')
        state = new Float32Array(updated); context = input.slice(-64)
        port?.postMessage({ type: 'vad-result', generation, sequence: item.sequence, probability })
      } catch { if (token === epoch) fail() }
    }
  } finally { busy = false }
}
function receive(event: MessageEvent): void {
  const data = event.data as Partial<Block> & { type?: string; id?: number }
  if (data?.type === 'ping') {
    self.postMessage({ type: 'pong', id: data.id })
    return
  }
  if (data?.type === 'reset') {
    if (Number.isSafeInteger(data.generation) && data.generation! >= generation) reset(data.generation!)
    return
  }
  if (data?.type !== 'vad-block' || data.generation !== generation || failed) return
  if (!(data.samples instanceof Float32Array) || data.samples.length !== 1536
    || !data.samples.every(Number.isFinite)) { fail(); return }
  if (resyncing) {
    // The worklet may have already queued a few blocks with the old sequence
    // before it receives vad-reset. Ignore those until it starts at zero again.
    if (data.sequence !== 0) return
    resyncing = false
  }
  if (data.sequence !== next) { fail(); return }
  if (queue.length >= MAX_QUEUED_VAD_BLOCKS) {
    // Do not kill the classifier or the call for a scheduling burst. Drop the
    // backlog and this block, reset the recurrent state, and ask the worklet to
    // restart its VAD sequence at zero; the next live block becomes sequence 0.
    reset(generation)
    resyncing = true
    port?.postMessage({ type: 'vad-reset', generation })
    return
  }
  next++; queue.push(data as Block); void drain()
}
self.onmessage = async (event: MessageEvent) => {
  const data = event.data as { type?: string; modelUrl: string; ortBase: string; port?: MessagePort; id?: number }
  if (data?.type === 'ping') {
    self.postMessage({ type: 'pong', id: data.id })
    return
  }
  try {
    if (data?.type === 'init') {
      ort.env.wasm.wasmPaths = data.ortBase; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error'
      session = await ort.InferenceSession.create(data.modelUrl, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
      for (let i = 0; i < 3; i++) await session.run({
        input: new ort.Tensor('float32', new Float32Array(576), [1, 576]),
        state: new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]),
        sr: new ort.Tensor('int64', new BigInt64Array([16000n]), []),
      })
      reset(0); self.postMessage({ type: 'ready' })
    } else if (data?.type === 'connect' && data.port) {
      port?.close(); port = data.port; port.onmessage = receive; port.start()
      self.postMessage({ type: 'channel-ready' })
    }
  } catch { fail(); self.postMessage({ type: 'error' }) }
}
