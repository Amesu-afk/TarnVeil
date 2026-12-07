const CHANNELS = 9

class ShadowCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.enabled = false
    this.mode = 'raw'
    this.firstFrame = null
    this.frameCount = 0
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
        this.firstFrame = null
        this.frameCount = 0
        this.snapshotAtFrames = Array.isArray(data.snapshotAtFrames) ? data.snapshotAtFrames : []
        this.snapshotFrames = Number.isInteger(data.snapshotFrames) ? data.snapshotFrames : 48000
        this.nextSnapshot = 0
        this.snapshot = null
        this.snapshots = []
      } else if (data.type === 'finish') {
        this.enabled = false
        this.port.postMessage({
          type: 'done',
          firstFrame: this.firstFrame,
          frameCount: this.frameCount,
          snapshots: this.snapshots,
        })
      }
    }
  }

  process(inputs, outputs) {
    outputs[0][0].fill(0)
    if (!this.enabled) return true
    if (this.firstFrame === null) this.firstFrame = currentFrame
    const channels = []
    for (let channel = 0; channel < CHANNELS; channel++) {
      channels.push(inputs[channel]?.[0]?.slice() ?? new Float32Array(128))
    }

    if (this.mode === 'raw') {
      this.port.postMessage({ type: 'chunk', channels })
    } else {
      if (this.nextSnapshot < this.snapshotAtFrames.length && currentFrame >= this.snapshotAtFrames[this.nextSnapshot]) {
        if (!this.snapshot) this.snapshot = { startFrame: currentFrame, chunks: [], samples: 0 }
      }
      if (this.snapshot && this.snapshot.samples < this.snapshotFrames) {
        this.snapshot.chunks.push(channels)
        this.snapshot.samples += 128
        if (this.snapshot.samples >= this.snapshotFrames) {
          this.snapshots.push(this.snapshot)
          this.snapshot = null
          this.nextSnapshot++
        }
      }
    }
    this.frameCount += 128
    return true
  }
}

registerProcessor('shadow-capture', ShadowCapture)
