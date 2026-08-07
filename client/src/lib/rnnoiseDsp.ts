// RNNoise processes fixed 10 ms frames at 48 kHz, while the existing Smart
// worker exchanges 16 ms GTCRN blocks. This adapter keeps both clocks aligned
// without dropping or duplicating samples and adds one RNNoise frame of fixed
// startup latency so every call can return exactly as many samples as it got.

export const RNNOISE_FRAME = 480
const QUEUE_CAPACITY = RNNOISE_FRAME * 8

export type RnnoiseFrameProcessor = (input: Float32Array, output: Float32Array) => void

export class RnnoiseFrameAdapter {
  private readonly frameInput = new Float32Array(RNNOISE_FRAME)
  private readonly frameOutput = new Float32Array(RNNOISE_FRAME)
  private readonly queue = new Float32Array(QUEUE_CAPACITY)
  private inputLength = 0
  private queueRead = 0
  private queueWrite = RNNOISE_FRAME
  private queueLength = RNNOISE_FRAME

  constructor(private readonly processFrame: RnnoiseFrameProcessor) {}

  reset(): void {
    this.frameInput.fill(0)
    this.frameOutput.fill(0)
    this.queue.fill(0)
    this.inputLength = 0
    this.queueRead = 0
    this.queueWrite = RNNOISE_FRAME
    this.queueLength = RNNOISE_FRAME
  }

  process(input: Float32Array, output: Float32Array): void {
    if (output.length !== input.length) throw new Error('RNNoise block size mismatch')

    for (let index = 0; index < input.length; index++) {
      this.frameInput[this.inputLength++] = input[index]
      if (this.inputLength === RNNOISE_FRAME) {
        this.processFrame(this.frameInput, this.frameOutput)
        this.enqueue(this.frameOutput)
        this.inputLength = 0
      }
    }

    for (let index = 0; index < output.length; index++) {
      // The initial frame guarantees enough output for every normal block. A
      // zero fallback keeps a malformed caller from leaking stale queue data.
      if (this.queueLength === 0) {
        output[index] = 0
        continue
      }
      output[index] = this.queue[this.queueRead]
      this.queueRead = (this.queueRead + 1) % QUEUE_CAPACITY
      this.queueLength--
    }
  }

  private enqueue(frame: Float32Array): void {
    if (this.queueLength + frame.length > QUEUE_CAPACITY) {
      throw new Error('RNNoise output queue overflow')
    }
    for (let index = 0; index < frame.length; index++) {
      this.queue[this.queueWrite] = frame[index]
      this.queueWrite = (this.queueWrite + 1) % QUEUE_CAPACITY
    }
    this.queueLength += frame.length
  }
}
