import captureWorkletUrl from './pcmCaptureWorklet.ts?worker&url'
import { encodeMonoWav } from './noiseDataset'
import {
  createClickSuppressorNode,
  installInputNoiseHints,
} from './clickSuppressor'
import { createSmartNetNode, type SmartNetNode } from './smartnet'
import { waitForWorkletReady, workletBlobUrl } from './workletLoader'

const CAPTURE_NODE = 'tarnveil-pcm-capture'
const READY_TIMEOUT_MS = 5_000
const COMMAND_TIMEOUT_MS = 2_000
const WARMUP_MS = 700
const registered = new WeakSet<BaseAudioContext>()

export type MicAbMode = 'full' | 'quiet-only'

export interface MicAbInputEvent {
  kind: 'keyboard' | 'pointer'
  atMs: number
}

export interface MicAbRecording {
  sampleRate: number
  raw: Float32Array
  full: Float32Array
  quietOnly: Float32Array
  inputEvents: MicAbInputEvent[]
}

export interface PreparedMicAb {
  sampleRate: number
  rawWav: ArrayBuffer
  aWav: ArrayBuffer
  bWav: ArrayBuffer
  aMode: MicAbMode
  bMode: MicAbMode
  durationMs: number
  fullGain: number
  quietOnlyGain: number
  eventsJson: string
}

function waitForCommand(register: (finish: () => void) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('PCM-рекордер не ответил'))
    }, COMMAND_TIMEOUT_MS)
    register(() => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    })
  })
}

class PcmTap {
  private chunks: Float32Array[] = []
  private resetDone: (() => void) | null = null
  private stopDone: (() => void) | null = null

  private constructor(readonly node: AudioWorkletNode) {
    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; samples?: Float32Array }
      if (data?.type === 'chunk' && data.samples instanceof Float32Array) {
        this.chunks.push(data.samples)
      } else if (data?.type === 'capture-reset') {
        // Discard chunks which were already queued when RESET_CAPTURE was sent.
        this.chunks = []
        this.resetDone?.()
        this.resetDone = null
      } else if (data?.type === 'capture-stopped') {
        this.stopDone?.()
        this.stopDone = null
      }
    }
  }

  static async create(context: AudioContext): Promise<PcmTap> {
    if (!registered.has(context)) {
      await context.audioWorklet.addModule(await workletBlobUrl(captureWorkletUrl))
      registered.add(context)
    }
    const node = new AudioWorkletNode(context, CAPTURE_NODE, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
    })
    if (!await waitForWorkletReady(node, READY_TIMEOUT_MS)) {
      node.disconnect()
      throw new Error('Не удалось запустить PCM-рекордер')
    }
    return new PcmTap(node)
  }

  reset(): Promise<void> {
    return waitForCommand((finish) => {
      this.resetDone = finish
      this.node.port.postMessage({ type: 'RESET_CAPTURE' })
    })
  }

  async stop(): Promise<Float32Array> {
    await waitForCommand((finish) => {
      this.stopDone = finish
      this.node.port.postMessage({ type: 'STOP_CAPTURE' })
    })
    const length = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const samples = new Float32Array(length)
    let offset = 0
    for (const chunk of this.chunks) {
      samples.set(chunk, offset)
      offset += chunk.length
    }
    return samples
  }

  disconnect(): void {
    this.node.port.onmessage = null
    this.node.disconnect()
  }
}

function recordingConstraints(deviceId: string): MediaTrackConstraints {
  return {
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48_000 },
    sampleSize: { ideal: 16 },
    // The control really is raw. Both A/B branches receive this exact track and
    // apply the same production v33 after their respective click suppressor.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  }
}

export class MicAbRecorder {
  private stopped = false
  private runtimeFailure: string | null = null
  private inputEvents: MicAbInputEvent[] = []
  private captureStartedAt = 0

  private constructor(
    private readonly context: AudioContext,
    private readonly stream: MediaStream,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly fullClick: AudioWorkletNode,
    private readonly quietClick: AudioWorkletNode,
    private readonly fullSmart: SmartNetNode,
    private readonly quietSmart: SmartNetNode,
    private readonly rawTap: PcmTap,
    private readonly fullTap: PcmTap,
    private readonly quietTap: PcmTap,
    private readonly silentSink: GainNode,
    private readonly disposers: Array<() => void>,
  ) {}

  static async start(deviceId = ''): Promise<MicAbRecorder> {
    const context = new AudioContext({ sampleRate: 48_000, latencyHint: 'interactive' })
    let stream: MediaStream | null = null
    let source: MediaStreamAudioSourceNode | null = null
    let fullClick: AudioWorkletNode | null = null
    let quietClick: AudioWorkletNode | null = null
    let fullSmart: SmartNetNode | null = null
    let quietSmart: SmartNetNode | null = null
    let rawTap: PcmTap | null = null
    let fullTap: PcmTap | null = null
    let quietTap: PcmTap | null = null
    let silentSink: GainNode | null = null
    const disposers: Array<() => void> = []

    try {
      fullClick = await createClickSuppressorNode(
        context,
        'smartnet-v2',
        { v2Mode: 'full' },
      )
      quietClick = await createClickSuppressorNode(
        context,
        'smartnet-v2',
        { v2Mode: 'quiet-only' },
      )
      fullSmart = await createSmartNetNode(context)
      quietSmart = await createSmartNetNode(context)
      if (!fullClick || !quietClick || !fullSmart || !quietSmart) {
        throw new Error('Не удалось поднять обе ветки production v33')
      }

      rawTap = await PcmTap.create(context)
      fullTap = await PcmTap.create(context)
      quietTap = await PcmTap.create(context)
      stream = await navigator.mediaDevices.getUserMedia({
        audio: recordingConstraints(deviceId),
        video: false,
      })
      const track = stream.getAudioTracks()[0]
      if (!track) throw new Error('Микрофон не передал аудиодорожку')

      source = context.createMediaStreamSource(stream)
      silentSink = context.createGain()
      silentSink.gain.value = 0
      silentSink.connect(context.destination)

      source.connect(rawTap.node)
      rawTap.node.connect(silentSink)

      fullClick.port.postMessage({ type: 'RESET' })
      fullSmart.node.port.postMessage({ type: 'RESET' })
      source.connect(fullClick)
      fullClick.connect(fullSmart.node)
      fullSmart.node.connect(fullTap.node)
      fullTap.node.connect(silentSink)

      quietClick.port.postMessage({ type: 'RESET' })
      quietSmart.node.port.postMessage({ type: 'RESET' })
      source.connect(quietClick)
      quietClick.connect(quietSmart.node)
      quietSmart.node.connect(quietTap.node)
      quietTap.node.connect(silentSink)

      disposers.push(installInputNoiseHints(fullClick))
      disposers.push(installInputNoiseHints(quietClick))

      const recorder = new MicAbRecorder(
        context,
        stream,
        source,
        fullClick,
        quietClick,
        fullSmart,
        quietSmart,
        rawTap,
        fullTap,
        quietTap,
        silentSink,
        disposers,
      )
      disposers.push(fullSmart.onFailure((reason) => { recorder.runtimeFailure = `full: ${reason}` }))
      disposers.push(quietSmart.onFailure((reason) => { recorder.runtimeFailure = `quiet-only: ${reason}` }))

      await context.resume()
      // Let both recurrent chains and their two-block jitter buffers reach a
      // steady state, then clear only the recorders. The actual A/B starts on the
      // same audio quantum without resetting the models back into passthrough.
      await new Promise<void>((resolve) => setTimeout(resolve, WARMUP_MS))
      await Promise.all([rawTap.reset(), fullTap.reset(), quietTap.reset()])
      recorder.captureStartedAt = performance.now()
      if (typeof window !== 'undefined') {
        const recordInputEvent = (event: Event) => {
          if (!event.isTrusted) return
          if (event instanceof KeyboardEvent && event.repeat) return
          recorder.inputEvents.push({
            kind: event instanceof KeyboardEvent ? 'keyboard' : 'pointer',
            atMs: Math.max(0, performance.now() - recorder.captureStartedAt),
          })
        }
        const names = ['pointerdown', 'pointerup', 'keydown', 'keyup'] as const
        for (const name of names) {
          window.addEventListener(name, recordInputEvent, { capture: true, passive: true })
        }
        disposers.push(() => {
          for (const name of names) window.removeEventListener(name, recordInputEvent, { capture: true })
        })
      }
      return recorder
    } catch (error) {
      for (const dispose of disposers) dispose()
      source?.disconnect()
      fullClick?.disconnect()
      quietClick?.disconnect()
      fullSmart?.dispose()
      quietSmart?.dispose()
      rawTap?.disconnect()
      fullTap?.disconnect()
      quietTap?.disconnect()
      silentSink?.disconnect()
      stream?.getTracks().forEach((item) => item.stop())
      await context.close().catch(() => {})
      throw error
    }
  }

  private async cleanup(): Promise<void> {
    for (const dispose of this.disposers.splice(0)) dispose()
    this.source.disconnect()
    this.fullClick.disconnect()
    this.quietClick.disconnect()
    this.fullSmart.dispose()
    this.quietSmart.dispose()
    this.rawTap.disconnect()
    this.fullTap.disconnect()
    this.quietTap.disconnect()
    this.silentSink.disconnect()
    this.stream.getTracks().forEach((item) => item.stop())
    await this.context.close().catch(() => {})
  }

  async stop(): Promise<MicAbRecording> {
    if (this.stopped) throw new Error('A/B-запись уже остановлена')
    this.stopped = true
    try {
      const [raw, full, quietOnly] = await Promise.all([
        this.rawTap.stop(),
        this.fullTap.stop(),
        this.quietTap.stop(),
      ])
      if (this.runtimeFailure) {
        throw new Error(`SmartNet сбросил обработку во время записи (${this.runtimeFailure})`)
      }
      const length = Math.min(raw.length, full.length, quietOnly.length)
      if (length < this.context.sampleRate * 2) throw new Error('A/B-запись получилась слишком короткой')
      return {
        sampleRate: this.context.sampleRate,
        raw: raw.slice(0, length),
        full: full.slice(0, length),
        quietOnly: quietOnly.slice(0, length),
        inputEvents: this.inputEvents.filter(
          (event) => event.atMs <= (length / this.context.sampleRate) * 1_000,
        ),
      }
    } finally {
      await this.cleanup()
    }
  }

  async discard(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    await this.cleanup()
  }
}

function rms(samples: Float32Array, from: number, to: number): number {
  let squareSum = 0
  for (let index = from; index < to; index += 1) {
    const sample = samples[index] ?? 0
    squareSum += sample * sample
  }
  return Math.sqrt(squareSum / Math.max(1, to - from))
}

function peakAfterGain(samples: Float32Array, gain: number): number {
  let peak = 0
  for (let index = 0; index < samples.length; index += 1) {
    peak = Math.max(peak, Math.abs(samples[index] ?? 0) * gain)
  }
  return peak
}

function applyGain(samples: Float32Array, gain: number): Float32Array {
  return Float32Array.from(samples, (sample) => sample * gain)
}

export function levelMatchMicAb(
  full: Float32Array,
  quietOnly: Float32Array,
  sampleRate: number,
): { full: Float32Array; quietOnly: Float32Array; fullGain: number; quietOnlyGain: number } {
  const length = Math.min(full.length, quietOnly.length)
  const edge = Math.min(Math.round(sampleRate * 0.1), Math.floor(length / 4))
  const from = edge
  const to = Math.max(from + 1, length - edge)
  const fullRms = rms(full, from, to)
  const quietRms = rms(quietOnly, from, to)
  const target = Math.sqrt(Math.max(fullRms, 1e-12) * Math.max(quietRms, 1e-12))
  let fullGain = fullRms > 1e-8 ? target / fullRms : 1
  let quietOnlyGain = quietRms > 1e-8 ? target / quietRms : 1
  // Matching must remove loudness bias, not hide a broken branch by adding 20 dB.
  fullGain = Math.max(0.5, Math.min(2, fullGain))
  quietOnlyGain = Math.max(0.5, Math.min(2, quietOnlyGain))
  const loudest = Math.max(
    peakAfterGain(full.subarray(0, length), fullGain),
    peakAfterGain(quietOnly.subarray(0, length), quietOnlyGain),
  )
  const common = loudest > 0.98 ? 0.98 / loudest : 1
  fullGain *= common
  quietOnlyGain *= common
  return {
    full: applyGain(full.subarray(0, length), fullGain),
    quietOnly: applyGain(quietOnly.subarray(0, length), quietOnlyGain),
    fullGain,
    quietOnlyGain,
  }
}

function secureQuietIsA(): boolean {
  try {
    const value = new Uint32Array(1)
    crypto.getRandomValues(value)
    return (value[0] & 1) === 0
  } catch {
    return Math.random() < 0.5
  }
}

export function prepareBlindMicAb(
  recording: MicAbRecording,
  quietIsA = secureQuietIsA(),
): PreparedMicAb {
  const matched = levelMatchMicAb(
    recording.full,
    recording.quietOnly,
    recording.sampleRate,
  )
  const a = quietIsA ? matched.quietOnly : matched.full
  const b = quietIsA ? matched.full : matched.quietOnly
  const length = Math.min(recording.raw.length, a.length, b.length)
  return {
    sampleRate: recording.sampleRate,
    rawWav: encodeMonoWav(recording.raw.subarray(0, length), recording.sampleRate),
    aWav: encodeMonoWav(a.subarray(0, length), recording.sampleRate),
    bWav: encodeMonoWav(b.subarray(0, length), recording.sampleRate),
    aMode: quietIsA ? 'quiet-only' : 'full',
    bMode: quietIsA ? 'full' : 'quiet-only',
    durationMs: Math.round((length / recording.sampleRate) * 1_000),
    fullGain: matched.fullGain,
    quietOnlyGain: matched.quietOnlyGain,
    eventsJson: JSON.stringify({
      version: 1,
      sampleRate: recording.sampleRate,
      durationMs: Math.round((length / recording.sampleRate) * 1_000),
      events: recording.inputEvents.map((event) => ({
        kind: event.kind,
        atMs: Math.round(event.atMs * 1000) / 1000,
      })),
      privacy: 'Only event kind and relative time are stored; no key, button, coordinates, or text.',
    }, null, 2),
  }
}
