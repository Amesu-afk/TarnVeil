/// <reference lib="webworker" />
// Realtime SmartNet edge: exact model hops and one timestamped playback clock.
import { SMARTNET_FRAME, SMARTNET_HOP, SMARTNET_MAX_PENDING_HOPS, SMARTNET_SUBFRAME_DELAY } from '../../src/lib/audio/smartnetDsp'
import { SmartNetPlayout } from '../../src/lib/audio/smartnetPlayout'
import { readSmartNetDiagnosticRequest } from '../../src/lib/audio/smartnetDiagnostics'
import type { SmartNetDiagnosticRequest } from '../../src/lib/audio/smartnetDiagnostics'

const NODE_NAME = 'tarnveil-smartnet-protected'
const STARTUP_TIMEOUT_BLOCKS = 75
const STATS_EVERY_BLOCKS = 375
type RuntimeFailureReason = 'overrun' | 'inference' | 'startup-timeout' | 'unknown'

declare const registerProcessor: (name: string, processor: unknown) => void
declare const currentFrame: number
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

interface DiagnosticHop {
  generation: number
  sequence: number
  inputStartFrame: number
  sentFrame: number
  sentEpochMs: number | null
  receivedFrame: number | null
  receivedEpochMs: number | null
  sourcePositionAtReceipt: number | null
  resultStartSample: number | null
}

interface DiagnosticCapture extends SmartNetDiagnosticRequest {
  frames: DiagnosticHop[]
  bySequence: Map<string, DiagnosticHop>
}

class SmartNetProcessor extends AudioWorkletProcessor {
  private readonly pending = new Float32Array(SMARTNET_HOP)
  private pendingFill = 0
  private readonly pendingReference = new Float32Array(SMARTNET_HOP)
  private readonly hopBuffers: Float32Array[] = []
  private readonly playout = new SmartNetPlayout(samples => {
    // A result stays owned by playout until every source sample has passed.
    // Only returned, attached buffers can become future input hops.
    if (samples.length === SMARTNET_HOP && this.hopBuffers.length < SMARTNET_MAX_PENDING_HOPS) {
      this.hopBuffers.push(samples)
    }
  })
  private hopBuffersCreated = 0
  private hopBuffersReused = 0
  private mono = new Float32Array(128)
  private audioPort: MessagePort | null = null
  private generation = 0
  private receivedBlocks = 0
  private sentBlocks = 0
  private bypass = false
  private statsCountdown = STATS_EVERY_BLOCKS
  private frameTicks = 0
  private sourceOriginFrame: number | null = null
  private diagnostic: DiagnosticCapture | null = null

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; port?: MessagePort; reason?: RuntimeFailureReason;
        id?: string; maxBlocks?: number }
      if (import.meta.env.DEV && data?.type === 'diagnostic-start') {
        const request = readSmartNetDiagnosticRequest(data)
        if (request && !this.diagnostic) {
          this.diagnostic = { ...request, frames: [], bySequence: new Map() }
          this.port.postMessage({ type: 'diagnostic-ready', id: request.id })
        }
        return
      }
      if (import.meta.env.DEV && data?.type === 'diagnostic-stop') {
        if (this.diagnostic && this.diagnostic.id === data.id) {
          this.port.postMessage({ type: 'diagnostic-result', id: data.id, frames: this.diagnostic.frames })
          this.diagnostic = null
        }
        return
      }
      if (data?.type === 'connect' && data.port) {
        this.audioPort?.close()
        this.audioPort = data.port
        this.audioPort.onmessage = message => this.handleWorkerMessage(message)
        this.audioPort.start()
        this.port.postMessage({ type: 'channel-ready' })
      } else if (data?.type === 'DISCONNECT') {
        if (this.audioPort) {
          this.audioPort.onmessage = null
          this.audioPort.close()
          this.audioPort = null
        }
      } else if (data?.type === 'RESET') {
        this.reset()
        this.audioPort?.postMessage({ type: 'reset', generation: this.generation })
      } else if (data?.type === 'BYPASS') this.failOpen(data.reason ?? 'unknown')
    }
    this.port.postMessage({ type: 'ready' })
  }

  private handleWorkerMessage(event: MessageEvent): void {
    const data = event.data as { type?: string; samples?: Float32Array; reason?: RuntimeFailureReason;
      sequence?: number; generation?: number; startSample?: number }
    if (data?.generation !== this.generation) return
    if (data.type === 'block' && !this.bypass) {
      const { samples, sequence, startSample } = data
      if (!(samples instanceof Float32Array) || samples.length !== SMARTNET_HOP || !samples.every(Number.isFinite)
        || sequence !== this.receivedBlocks || sequence >= this.sentBlocks
        || (startSample !== sequence * SMARTNET_HOP - SMARTNET_SUBFRAME_DELAY
          && startSample !== sequence * SMARTNET_HOP - (SMARTNET_FRAME - SMARTNET_HOP))) {
        this.failOpen('inference')
        return
      }
      this.receivedBlocks++
      if (import.meta.env.DEV && this.diagnostic) {
        const trace = this.diagnostic.bySequence.get(`${this.generation}/${sequence}`)
        if (trace) {
          trace.receivedFrame = typeof currentFrame === 'number' ? currentFrame : 0
          trace.receivedEpochMs = typeof Date === 'function' ? Date.now() : null
          trace.sourcePositionAtReceipt = this.playout.sourcePosition
          trace.resultStartSample = startSample!
        }
      }
      this.playout.push(startSample!, samples)
    } else if (data.type === 'runtime-failure') this.failOpen(data.reason ?? 'unknown')
  }

  private reset(): void {
    this.generation++
    this.playout.reset()
    this.pendingFill = 0
    this.pendingReference.fill(0)
    this.receivedBlocks = 0
    this.sentBlocks = 0
    this.hopBuffersCreated = 0
    this.hopBuffersReused = 0
    this.bypass = false
    this.statsCountdown = STATS_EVERY_BLOCKS
    this.sourceOriginFrame = null
  }

  private failOpen(reason: RuntimeFailureReason): void {
    if (this.bypass) return
    this.bypass = true
    this.playout.bypass()
    this.port.postMessage({ type: 'runtime-failure', reason, playbackDelaySamples: this.playout.delaySamples })
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (++this.frameTicks >= 100) {
      this.frameTicks = 0
      this.port.postMessage({ type: 'frame' })
    }
    const output = outputs[0]?.[0]
    if (!output) return true
    // The node can render while its Worker is still loading. Do not start a
    // zero-delay raw clock then: every model result would arrive behind it.
    // Source sample zero belongs to the connected stream, not initialization.
    if (!this.audioPort && !this.bypass) { output.fill(0); return true }
    const channels = inputs[0] ?? []
    // Channel setup can complete before the microphone source is connected.
    // Empty inputs during that interval are not microphone samples: consuming
    // them changes the model's first-hop state and ties its grid to load time.
    // Once a source has started, keep its clock through disconnections.
    if (this.sourceOriginFrame === null && channels.length === 0) { output.fill(0); return true }
    if (this.mono.length !== output.length) this.mono = new Float32Array(output.length)
    this.mono.fill(0)
    // The node downmixes explicitly; also handle multichannel input in direct hosts.
    for (const channel of channels) {
      for (let i = 0; i < output.length; i++) this.mono[i] += (channel[i] ?? 0) / channels.length
    }
    // AudioContext sample position of source sample zero, renewed after RESET.
    if (this.sourceOriginFrame === null) this.sourceOriginFrame = typeof currentFrame === 'number' ? currentFrame : 0
    this.playout.appendInput(this.mono)
    if (this.audioPort && !this.bypass) {
      for (let i = 0; i < this.mono.length; i++) {
        this.pendingReference[this.pendingFill] = inputs[1]?.[0]?.[i] ?? 0
        this.pending[this.pendingFill++] = this.mono[i]
        if (this.pendingFill !== SMARTNET_HOP) continue
        if (this.sentBlocks - this.receivedBlocks >= SMARTNET_MAX_PENDING_HOPS) { this.failOpen('overrun'); break }
        let block = this.hopBuffers.pop()
        if (block) this.hopBuffersReused++
        else { block = new Float32Array(SMARTNET_HOP); this.hopBuffersCreated++ }
        block.set(this.pending)
        const sequence = this.sentBlocks++
        this.pendingFill = 0
        if (import.meta.env.DEV && this.diagnostic && this.diagnostic.frames.length < this.diagnostic.maxBlocks) {
          const trace: DiagnosticHop = { sequence, generation: this.generation,
            inputStartFrame: this.sourceOriginFrame! + sequence * SMARTNET_HOP,
            sentFrame: typeof currentFrame === 'number' ? currentFrame : 0,
            sentEpochMs: typeof Date === 'function' ? Date.now() : null,
            receivedFrame: null, receivedEpochMs: null, sourcePositionAtReceipt: null, resultStartSample: null }
          this.diagnostic.frames.push(trace)
          this.diagnostic.bySequence.set(`${this.generation}/${sequence}`, trace)
        }
        const reference = this.pendingReference.slice()
        this.audioPort.postMessage({ type: 'block', sequence, generation: this.generation, samples: block, reference }, [block.buffer, reference.buffer])
      }
    }
    const started = this.playout.started
    this.playout.render(output, this.bypass)
    if (!started && this.playout.started) this.reportStats(true)
    else this.reportStats()
    if (!this.playout.started && this.sentBlocks >= STARTUP_TIMEOUT_BLOCKS) this.failOpen('startup-timeout')
    return true
  }

  private reportStats(force = false): void {
    if (!force && --this.statsCountdown > 0) return
    this.statsCountdown = STATS_EVERY_BLOCKS
    this.port.postMessage({ type: 'stats', underruns: this.playout.underruns, queueBlocks: this.playout.queuedBlocks,
      lateBlocks: this.playout.lateBlocks, playbackDelaySamples: this.playout.delaySamples,
      processedSamples: this.playout.processedSamples, underrunSamples: this.playout.underrunSamples,
      bypassSamples: this.playout.bypassSamples, sourceOriginFrame: this.sourceOriginFrame,
      hopBuffersCreated: this.hopBuffersCreated, hopBuffersReused: this.hopBuffersReused })
  }
}

registerProcessor(NODE_NAME, SmartNetProcessor)
export {}
