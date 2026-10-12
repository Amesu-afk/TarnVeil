const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>()

/** Full precision matters here: this value also controls AGC and voice activation. */
export function readAnalyserRms(analyser: AnalyserNode): number {
  let samples = buffers.get(analyser)
  if (!samples || samples.length !== analyser.fftSize) {
    samples = new Float32Array(analyser.fftSize)
    buffers.set(analyser, samples)
  }
  analyser.getFloatTimeDomainData(samples)
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}
