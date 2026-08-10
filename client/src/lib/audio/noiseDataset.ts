export type NoiseDatasetCategory = 'mouse' | 'keyboard' | 'breath' | 'room'

export interface NoiseDatasetCounts {
  mouse: number
  keyboard: number
  breath: number
  room: number
}

export interface NoiseDatasetStatus {
  root: string
  counts: NoiseDatasetCounts
}

export interface NoiseSampleMetadata {
  sampleRate: number
  durationMs: number
  peak: number
  rms: number
  echoCancellation: boolean | null
  noiseSuppression: boolean | null
  autoGainControl: boolean | null
}

export interface SavedNoiseSample extends NoiseDatasetStatus {
  filePath: string
}

interface NoiseDatasetBridge {
  status(): Promise<NoiseDatasetStatus>
  saveSample(
    category: NoiseDatasetCategory,
    wav: ArrayBuffer,
    metadata: NoiseSampleMetadata,
  ): Promise<SavedNoiseSample>
  openFolder(): Promise<string>
}

async function parseBridgeResponse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as { error?: string }
  if (!response.ok) throw new Error(body.error || `Локальный рекордер вернул ошибку ${response.status}`)
  return body as T
}

const localDevNoiseDatasetBridge: NoiseDatasetBridge = {
  status: async () => parseBridgeResponse<NoiseDatasetStatus>(
    await fetch('/__tarnveil-noise-dataset/status', { cache: 'no-store' }),
  ),
  saveSample: async (category, wav, metadata) => parseBridgeResponse<SavedNoiseSample>(
    await fetch(`/__tarnveil-noise-dataset/save?category=${encodeURIComponent(category)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-TarnVeil-Noise-Metadata': encodeURIComponent(JSON.stringify(metadata)),
      },
      body: wav,
    }),
  ),
  openFolder: async () => parseBridgeResponse<{ root: string }>(
    await fetch('/__tarnveil-noise-dataset/open', { method: 'POST' }),
  ).then((result) => result.root),
}

export function noiseDatasetBridge(): NoiseDatasetBridge | null {
  if (typeof window === 'undefined') return null
  const electron = (window as Window & { electronNoiseDataset?: NoiseDatasetBridge }).electronNoiseDataset
  if (electron) return electron
  const localHost = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost'
  return import.meta.env.DEV && localHost ? localDevNoiseDatasetBridge : null
}

export interface RawNoiseRecording {
  wav: ArrayBuffer
  metadata: NoiseSampleMetadata
}

function settingBoolean(settings: MediaTrackSettings, key: 'echoCancellation' | 'noiseSuppression' | 'autoGainControl') {
  const value = settings[key]
  return typeof value === 'boolean' ? value : null
}

export function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2
  const dataBytes = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i))
  }

  text(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, dataBytes, true)

  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * bytesPerSample, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return buffer
}

export class RawNoiseRecorder {
  private stopped = false

  private constructor(
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly recorder: AudioWorkletNode,
    private readonly chunks: Float32Array[],
    private readonly settings: MediaTrackSettings,
  ) {}

  static async start(deviceId: string): Promise<RawNoiseRecorder> {
    const audio: MediaTrackConstraints = {
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      sampleSize: { ideal: 16 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false })
    const track = stream.getAudioTracks()[0]
    if (!track) {
      stream.getTracks().forEach((item) => item.stop())
      throw new Error('Микрофон не передал аудиодорожку')
    }

    const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
    let workletUrl = ''
    try {
      workletUrl = URL.createObjectURL(new Blob([`
        class TarnVeilRawNoiseRecorder extends AudioWorkletProcessor {
          process(inputs) {
            const input = inputs[0] && inputs[0][0]
            if (input && input.length) {
              const copy = new Float32Array(input.length)
              copy.set(input)
              this.port.postMessage(copy, [copy.buffer])
            }
            return true
          }
        }
        registerProcessor('tarnveil-raw-noise-recorder', TarnVeilRawNoiseRecorder)
      `], { type: 'text/javascript' }))
      await context.audioWorklet.addModule(workletUrl)

      const chunks: Float32Array[] = []
      const source = context.createMediaStreamSource(stream)
      const recorder = new AudioWorkletNode(context, 'tarnveil-raw-noise-recorder', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
      })
      recorder.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (event.data instanceof Float32Array) chunks.push(event.data)
      }
      source.connect(recorder)
      // The processor outputs silence, but connecting it keeps the pull-based Web Audio graph alive.
      recorder.connect(context.destination)
      await context.resume()
      return new RawNoiseRecorder(stream, context, source, recorder, chunks, track.getSettings())
    } catch (error) {
      stream.getTracks().forEach((item) => item.stop())
      await context.close().catch(() => {})
      throw error
    } finally {
      if (workletUrl) URL.revokeObjectURL(workletUrl)
    }
  }

  async stop(): Promise<RawNoiseRecording> {
    if (this.stopped) throw new Error('Запись уже остановлена')
    this.stopped = true

    this.source.disconnect()
    this.recorder.disconnect()
    this.stream.getTracks().forEach((track) => track.stop())
    await this.context.suspend().catch(() => {})
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    this.recorder.port.onmessage = null
    await this.context.close().catch(() => {})

    const length = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const samples = new Float32Array(length)
    let offset = 0
    let peak = 0
    let squareSum = 0
    for (const chunk of this.chunks) {
      samples.set(chunk, offset)
      offset += chunk.length
      for (let i = 0; i < chunk.length; i += 1) {
        const sample = chunk[i] ?? 0
        peak = Math.max(peak, Math.abs(sample))
        squareSum += sample * sample
      }
    }

    const sampleRate = this.context.sampleRate
    return {
      wav: encodeMonoWav(samples, sampleRate),
      metadata: {
        sampleRate,
        durationMs: Math.round((samples.length / sampleRate) * 1000),
        peak,
        rms: samples.length ? Math.sqrt(squareSum / samples.length) : 0,
        echoCancellation: settingBoolean(this.settings, 'echoCancellation'),
        noiseSuppression: settingBoolean(this.settings, 'noiseSuppression'),
        autoGainControl: settingBoolean(this.settings, 'autoGainControl'),
      },
    }
  }

  async discard(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.source.disconnect()
    this.recorder.disconnect()
    this.recorder.port.onmessage = null
    this.stream.getTracks().forEach((track) => track.stop())
    await this.context.close().catch(() => {})
  }
}
