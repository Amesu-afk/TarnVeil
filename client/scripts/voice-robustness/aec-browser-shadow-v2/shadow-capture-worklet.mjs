const CHANNELS = 10

class ShadowCaptureV2 extends AudioWorkletProcessor {
  constructor() {
    super()
    this.enabled = false
    this.mode = 'raw'
    this.live = false
    this.firstFrame = null
    this.lastFrame = null
    this.snapshotAtFrames = []
    this.snapshotFrames = 48000
    this.nextSnapshot = 0
    this.snapshot = null
    this.snapshots = []
    this.port.onmessage = event => {
      const data = event.data || {}
      if (data.type === 'start') {
        this.enabled = true
        this.mode = data.mode === 'telemetry' ? 'telemetry' : 'raw'
        this.live = data.live === true
        this.firstFrame = this.lastFrame = null
        this.snapshotAtFrames = Array.isArray(data.snapshotAtFrames) ? data.snapshotAtFrames : []
        this.snapshotFrames = Number.isInteger(data.snapshotFrames) ? data.snapshotFrames : 48000
        this.nextSnapshot = 0
        this.snapshot = null
        this.snapshots = []
        this.port.postMessage({ type: 'started', frame: currentFrame })
      } else if (data.type === 'snapshots') {
        this.snapshotAtFrames = Array.isArray(data.snapshotAtFrames) ? data.snapshotAtFrames : []
        this.nextSnapshot = 0
      } else if (data.type === 'finish') {
        this.enabled = false
        this.port.postMessage({
          type: 'done',
          firstFrame: this.firstFrame,
          lastFrame: this.lastFrame,
          frameCount: this.firstFrame === null ? 0 : this.lastFrame - this.firstFrame,
          snapshots: this.snapshots,
        })
      }
    }
  }

  process(inputs, outputs) {
    outputs[0][0].fill(0)
    if (!this.enabled) return true
    if (this.firstFrame === null) this.firstFrame = currentFrame
    this.lastFrame = currentFrame + 128
    const channels = []
    for (let channel = 0; channel < CHANNELS; channel++) channels.push(inputs[channel]?.[0]?.slice() ?? new Float32Array(128))

    if (this.mode === 'raw') {
      this.port.postMessage({ type: 'chunk', startFrame: currentFrame, endFrame: currentFrame + 128, channels })
      return true
    }

    if (this.nextSnapshot < this.snapshotAtFrames.length && currentFrame >= this.snapshotAtFrames[this.nextSnapshot]) {
      if (!this.snapshot) this.snapshot = { startFrame: currentFrame, endFrame: currentFrame, chunks: [], samples: 0 }
    }
    if (this.snapshot && this.snapshot.samples < this.snapshotFrames) {
      this.snapshot.chunks.push(channels)
      this.snapshot.samples += 128
      this.snapshot.endFrame = currentFrame + 128
      if (this.snapshot.samples >= this.snapshotFrames) {
        this.snapshots.push(this.snapshot)
        if (this.live) this.port.postMessage({ type: 'live-snapshot', snapshot: this.snapshot })
        this.snapshot = null
        this.nextSnapshot++
      }
    }
    return true
  }
}

registerProcessor('shadow-capture-v2', ShadowCaptureV2)
