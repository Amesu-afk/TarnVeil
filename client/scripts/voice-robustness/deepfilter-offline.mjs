// Run the shipped DeepFilter WASM and its patched Worklet without a microphone.
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

const vendorUrl = new URL('../../src/lib/audio/vendor/deepfilternet3.js', import.meta.url)
const wasmUrl = new URL('../../dfn3-assets/v3/pkg/df_bg.wasm', import.meta.url)
const modelUrl = new URL('../../dfn3-assets/v3/models/DeepFilterNet3_onnx.tar.gz', import.meta.url)

export async function loadDeepFilter() {
  const [vendor, wasmBytes, modelBytes] = await Promise.all([
    readFile(vendorUrl, 'utf8'), readFile(wasmUrl), readFile(modelUrl),
  ])
  const worklet = new Function(vendor.slice(0, vendor.indexOf('class DeepFilterNet3Core')) + '\nreturn workletCode;')()
  const ending = "registerProcessor('deepfilter-audio-processor', DeepFilterAudioProcessor);"
  if (!worklet.includes(ending)) throw Error('Unknown vendor Worklet')
  const expose = worklet.replace(ending, `return {
    Processor: DeepFilterAudioProcessor,
    initSync, create: df_create, frameLength: df_get_frame_length, frame: df_process_frame
  };`).replace('(function () {', 'return (function () {')
  const compiled = await WebAssembly.compile(wasmBytes)
  return {
    vendor, wasmBytes, modelBytes,
    process(samples, suppressionLevel = 95, workletMode = true) {
      if (!(samples instanceof Float32Array) || !samples.every(Number.isFinite)) throw Error('Finite mono PCM required')
      const messages = []
      const api = new Function('AudioWorkletProcessor', expose)(class {
        port = { postMessage(message) { messages.push(message) } }
      })
      let processor, handle, frameLength
      if (workletMode) {
        processor = new api.Processor({ processorOptions: { wasmModule: compiled, modelBytes, suppressionLevel } })
        if (!processor.isInitialized || !messages.some(m => m.type === 'ready')) throw Error('DeepFilter did not initialize')
        handle = processor.dfModel.handle; frameLength = processor.dfModel.frameLength
      } else {
        api.initSync(compiled); handle = api.create(modelBytes, suppressionLevel); frameLength = api.frameLength(handle)
      }
      const quantum = workletMode ? 128 : frameLength
      const output = new Float32Array(Math.ceil((samples.length + 48000) / quantum) * quantum)
      const block = new Float32Array(quantum), produced = new Float32Array(quantum), times = []
      try {
        for (let at = 0; at < output.length; at += quantum) {
          block.fill(0); if (at < samples.length) block.set(samples.subarray(at, at + quantum))
          const start = performance.now()
          if (workletMode) {
            produced.fill(0); processor.process([[block]], [[produced]])
            if (processor.bypass) throw Error('DeepFilter entered bypass')
            output.set(produced, at)
          } else output.set(api.frame(handle, block), at)
          times.push(performance.now() - start)
        }
        if (messages.some(m => m.type === 'runtime-failure' || m.type === 'error') || !output.every(Number.isFinite)) throw Error('DeepFilter failed')
        return { output, times, frameLength, messages }
      } finally {
        // df_create returns a raw handle, not a wasm-bindgen DfState pointer.
        // Upstream exposes no destructor for it. Release the whole isolated
        // instance with its JS closure instead of calling the wrong free API.
        processor = undefined
      }
    },
  }
}

// Calibrate once on a separate broadband signal, never on an evaluated target.
export function calibrationProbe() {
  let state = 20261024
  const samples = new Float32Array(48000)
  for (let i = 4800; i < 38400; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    samples[i] = ((state / 2 ** 32) * 2 - 1) * .02
  }
  return samples
}

export function measureFixedDelay(input, output, expectedGain = 1) {
  let best = { delay: -1, correlation: -Infinity }
  let inputPower = 0
  for (let i = 9600; i < 14400; i++) inputPower += input[i] ** 2
  for (let delay = 0; delay <= 6000; delay++) {
    let dot = 0, power = 0
    for (let i = 9600; i < 14400; i++) { const y = output[i + delay]; dot += input[i] * y; power += y * y }
    const correlation = dot / Math.sqrt(Math.max(inputPower * power, 1e-30))
    if (correlation > best.correlation) best = { delay, correlation }
  }
  if (best.correlation < .9999) throw Error('Bypass calibration did not reconstruct the independent probe')
  let maximumDifference = 0
  // The probe's stationary middle is below the learned noise floor. At1/2dB,
  // the known attenuation floor therefore gives a delayed scaled identity.
  for (let i = 9600; i < 14400; i++) maximumDifference = Math.max(maximumDifference, Math.abs(input[i] * expectedGain - output[i + best.delay]))
  if (maximumDifference > 2e-6) throw Error('Calibration has an unexpected waveform error')
  return { ...best, expectedGain, maximumDifference, checkedStartSample: 9600, checkedSamples: 4800 }
}
