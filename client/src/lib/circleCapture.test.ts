// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CircleCameraSwitchError, createCircleCapture } from './circleCapture'

function track(kind: 'audio' | 'video', facingMode = 'user') {
  return { kind, stop: vi.fn(), getSettings: () => ({ facingMode }) } as unknown as MediaStreamTrack & { stop: ReturnType<typeof vi.fn> }
}
function media(...tracks: MediaStreamTrack[]) {
  return {
    getTracks: () => [...tracks],
    getVideoTracks: () => tracks.filter(value => value.kind === 'video'),
    getAudioTracks: () => tracks.filter(value => value.kind === 'audio'),
    addTrack: (value: MediaStreamTrack) => tracks.push(value),
  } as unknown as MediaStream
}
const originalCapture = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'captureStream')
const originalDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
let canvasTrack: ReturnType<typeof track>
let output: MediaStream
type GetUserMedia = (constraints: MediaStreamConstraints) => Promise<MediaStream>
let getUserMedia: ReturnType<typeof vi.fn<GetUserMedia>>
let drawImage: ReturnType<typeof vi.fn>
let frames: FrameRequestCallback[]

beforeEach(() => {
  canvasTrack = track('video')
  output = media(canvasTrack)
  getUserMedia = vi.fn<GetUserMedia>()
  drawImage = vi.fn()
  frames = []
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', { configurable: true, value: vi.fn(() => output) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(480)
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.push(callback); return frames.length }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalCapture) Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', originalCapture)
  else Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream')
  if (originalDevices) Object.defineProperty(navigator, 'mediaDevices', originalDevices)
  else Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('continuous video messages across camera switches', () => {
  it('keeps the canvas video and original microphone, crops centrally, and releases every track once', async () => {
    const front = track('video'), microphone = track('audio')
    const capture = await createCircleCapture(media(front, microphone))
    expect(capture.stream.getVideoTracks()).toEqual([canvasTrack])
    expect(capture.stream.getAudioTracks()).toEqual([microphone])
    frames[0](40)
    expect(drawImage).toHaveBeenCalledWith(expect.any(HTMLVideoElement), 80, 0, 480, 480, 0, 0, 480, 480)
    capture.dispose()
    capture.dispose()
    for (const value of [front, microphone, canvasTrack]) expect(value.stop).toHaveBeenCalledTimes(1)
  })

  it('switches front to rear and back without changing recorder tracks or reopening the microphone', async () => {
    const front = track('video'), rear = track('video', 'environment'), frontAgain = track('video'), microphone = track('audio')
    const capture = await createCircleCapture(media(front, microphone))
    getUserMedia.mockImplementationOnce(async () => {
      expect(front.stop).toHaveBeenCalledTimes(1)
      expect(microphone.stop).not.toHaveBeenCalled()
      return media(rear)
    }).mockResolvedValueOnce(media(frontAgain))
    expect(await capture.switchCamera()).toBe('environment')
    expect(await capture.switchCamera()).toBe('user')
    expect(capture.stream).toBe(output)
    expect(capture.stream.getTracks()).toEqual([canvasTrack, microphone])
    expect(getUserMedia.mock.calls.map(([constraints]) => [constraints.audio, typeof constraints.video === 'object' ? constraints.video.facingMode : undefined])).toEqual([
      [false, { exact: 'environment' }], [false, { exact: 'user' }],
    ])
    expect(rear.stop).toHaveBeenCalledTimes(1)
    capture.dispose()
    for (const value of [front, rear, frontAgain, microphone, canvasTrack]) expect(value.stop).toHaveBeenCalledTimes(1)
  })

  it('restores the previous camera if the requested one is unavailable', async () => {
    const front = track('video'), microphone = track('audio'), restored = track('video')
    const capture = await createCircleCapture(media(front, microphone))
    getUserMedia.mockRejectedValueOnce(new DOMException('No rear camera', 'OverconstrainedError')).mockResolvedValueOnce(media(restored))
    await expect(capture.switchCamera()).rejects.toMatchObject({ recovered: true })
    expect(capture.facingMode).toBe('user')
    expect(capture.stream.getTracks()).toEqual([canvasTrack, microphone])
    expect(microphone.stop).not.toHaveBeenCalled()
    capture.dispose()
    expect(restored.stop).toHaveBeenCalledTimes(1)
  })

  it('reports when neither the new nor the previous camera can be opened', async () => {
    const capture = await createCircleCapture(media(track('video'), track('audio')))
    getUserMedia.mockRejectedValue(new DOMException('Camera busy', 'NotReadableError'))
    await expect(capture.switchCamera()).rejects.toEqual(new CircleCameraSwitchError(false))
    capture.dispose()
  })

  it('stops a late camera result after the recording has already ended, without recovery', async () => {
    const rear = track('video', 'environment'), microphone = track('audio')
    let finish!: (value: MediaStream) => void
    getUserMedia.mockImplementation(() => new Promise<MediaStream>(resolve => { finish = resolve }))
    const capture = await createCircleCapture(media(track('video'), microphone))
    const switchResult = capture.switchCamera()
    const rejected = expect(switchResult).rejects.toMatchObject({ name: 'AbortError' })
    capture.dispose()
    finish(media(rear))
    await rejected
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    for (const value of [rear, microphone, canvasTrack]) expect(value.stop).toHaveBeenCalledTimes(1)
  })

  it('does not open parallel camera requests on repeated taps', async () => {
    let finish!: (value: MediaStream) => void
    getUserMedia.mockImplementation(() => new Promise<MediaStream>(resolve => { finish = resolve }))
    const capture = await createCircleCapture(media(track('video'), track('audio')))
    const first = capture.switchCamera()
    expect(await capture.switchCamera()).toBe('user')
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    finish(media(track('video', 'environment')))
    expect(await first).toBe('environment')
    capture.dispose()
  })

  it('releases pending playback when the hold is canceled before recording starts', async () => {
    const front = track('video'), microphone = track('audio')
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => new Promise(() => {}))
    const controller = new AbortController()
    const capture = createCircleCapture(media(front, microphone), controller.signal)
    const rejected = expect(capture).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejected
    for (const value of [front, microphone, canvasTrack]) expect(value.stop).toHaveBeenCalledTimes(1)
  })

  it('retains ordinary recording on devices without canvas capture', async () => {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream')
    const front = track('video'), microphone = track('audio'), initial = media(front, microphone)
    const capture = await createCircleCapture(initial)
    expect(capture.stream).toBe(initial)
    expect(capture.canSwitchCamera).toBe(false)
    capture.dispose()
    for (const value of [front, microphone]) expect(value.stop).toHaveBeenCalledTimes(1)
  })
})
