export type CircleCameraFacing = 'user' | 'environment'

export interface CircleCapture {
  readonly stream: MediaStream
  readonly canSwitchCamera: boolean
  readonly facingMode: CircleCameraFacing
  switchCamera: () => Promise<CircleCameraFacing>
  dispose: () => void
}

export class CircleCameraSwitchError extends Error {
  constructor(readonly recovered: boolean) {
    super('Camera switch failed')
  }
}

function videoConstraints(facingMode: CircleCameraFacing, exact = true): MediaTrackConstraints {
  return {
    facingMode: exact ? { exact: facingMode } : { ideal: facingMode },
    width: { ideal: 480 },
    height: { ideal: 480 },
    frameRate: { ideal: 30 },
  }
}

// A recorder cannot replace its track set mid-recording. Render camera sources
// into one persistent canvas track; the microphone also stays the same.
export async function createCircleCapture(initialStream: MediaStream, signal?: AbortSignal, switchable = true): Promise<CircleCapture> {
  const canvas = document.createElement('canvas')
  let facingMode: CircleCameraFacing = initialStream.getVideoTracks?.()[0]?.getSettings?.().facingMode === 'environment' ? 'environment' : 'user'
  let closed = false
  if (!switchable || typeof canvas.captureStream !== 'function') {
    return {
      stream: initialStream,
      canSwitchCamera: false,
      get facingMode() { return facingMode },
      switchCamera: async () => { throw new DOMException('Camera switching is unavailable', 'NotSupportedError') },
      dispose: () => {
        if (closed) return
        closed = true
        initialStream.getTracks().forEach(track => track.stop())
      },
    }
  }
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) {
    initialStream.getTracks().forEach(track => track.stop())
    throw new Error('Video rendering is unavailable')
  }
  canvas.width = canvas.height = 480
  const source = document.createElement('video')
  source.muted = true
  source.playsInline = true
  let cameraStream = initialStream
  let switching = false
  let frame = 0
  let previousFrame = 0
  const stream = canvas.captureStream(30)
  initialStream.getAudioTracks().forEach(track => stream.addTrack(track))
  const stopped = new Set<MediaStreamTrack>()
  function stopTracks(value: MediaStream) {
    for (const track of value.getTracks()) {
      if (stopped.has(track)) continue
      stopped.add(track)
      track.stop()
    }
  }
  function dispose() {
    if (closed) return
    closed = true
    cancelAnimationFrame(frame)
    source.pause()
    source.srcObject = null
    for (const value of [initialStream, cameraStream, stream]) stopTracks(value)
  }
  function draw(now: number) {
    if (closed) return
    if (now - previousFrame >= 1000 / 30 && source.readyState >= 2 && source.videoWidth && source.videoHeight) {
      const side = Math.min(source.videoWidth, source.videoHeight)
      context!.drawImage(source, (source.videoWidth - side) / 2, (source.videoHeight - side) / 2, side, side, 0, 0, 480, 480)
      previousFrame = now
    }
    frame = requestAnimationFrame(draw)
  }
  async function attach(value: MediaStream) {
    if (closed) {
      stopTracks(value)
      throw new DOMException('Recording ended', 'AbortError')
    }
    cameraStream = value
    source.srcObject = value
    await source.play()
    if (closed) throw new DOMException('Recording ended', 'AbortError')
  }
  let abortStart: (() => void) | undefined
  try {
    if (signal?.aborted) throw new DOMException('Recording canceled', 'AbortError')
    const aborted = new Promise<never>((_resolve, reject) => {
      abortStart = () => reject(new DOMException('Recording canceled', 'AbortError'))
      signal?.addEventListener('abort', abortStart, { once: true })
    })
    await Promise.race([attach(initialStream), aborted])
    if (signal?.aborted) throw new DOMException('Recording canceled', 'AbortError')
    context.fillStyle = '#000'
    context.fillRect(0, 0, 480, 480)
    frame = requestAnimationFrame(draw)
  } catch (cause) {
    dispose()
    throw cause
  } finally {
    if (abortStart) signal?.removeEventListener('abort', abortStart)
  }
  return {
    stream,
    canSwitchCamera: true,
    get facingMode() { return facingMode },
    dispose,
    async switchCamera() {
      if (closed) throw new DOMException('Recording ended', 'AbortError')
      if (switching) return facingMode
      switching = true
      const previousFacing = facingMode
      const nextFacing = facingMode === 'user' ? 'environment' : 'user'
      let candidate: MediaStream | undefined
      // Phones often allow only one camera at a time. The canvas holds the last
      // frame while the hardware switches; audio and the recorder keep running.
      for (const track of cameraStream.getVideoTracks()) {
        if (!stopped.has(track)) { stopped.add(track); track.stop() }
      }
      source.srcObject = null
      try {
        candidate = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(nextFacing), audio: false })
        await attach(candidate)
        const actualFacing = candidate.getVideoTracks()[0]?.getSettings?.().facingMode
        if (actualFacing && actualFacing !== nextFacing) throw new Error('Requested camera was not selected')
        facingMode = nextFacing
        return facingMode
      } catch (cause) {
        if (candidate) stopTracks(candidate)
        if (closed) throw cause
        let recovered = false
        try {
          const restored = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(previousFacing, false), audio: false })
          await attach(restored)
          recovered = true
        } catch {
          // The caller cancels if both camera selection and recovery failed.
        }
        if (closed) throw new DOMException('Recording ended', 'AbortError')
        throw new CircleCameraSwitchError(recovered)
      } finally {
        switching = false
      }
    },
  }
}
