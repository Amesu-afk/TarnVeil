// Classifier-only anti-aliasing for the optional Silero VAD path.
// 63-tap, 48 kHz, 7.2 kHz cutoff, Kaiser beta 8; linear-phase delay 31 samples.
const TAPS = new Float32Array([
  -1.942813105e-5, 0, 8.820936637e-5, .0001764126355, 9.071217937e-5,
  -.0002594011603, -.0006380861159, -.0005257033044, .000377630291, .001554295653,
  .001736021484, 0, -.00285931048, -.004232199863, -.001713026781, .004021381494,
  .00837594457, .005986413918, -.003805603832, -.01410240773, -.01440384798, 0,
  .0207406655, .02937836759, .01158448867, -.02707095258, -.05772221461, -.0439379774,
  .03165547177, .1490197033, .2565092146, .2999904752, .2565092146, .1490197033,
  .03165547177, -.0439379774, -.05772221461, -.02707095258, .01158448867, .02937836759,
  .0207406655, 0, -.01440384798, -.01410240773, -.003805603832, .005986413918,
  .00837594457, .004021381494, -.001713026781, -.004232199863, -.00285931048, 0,
  .001736021484, .001554295653, .000377630291, -.0005257033044, -.0006380861159,
  -.0002594011603, 9.071217937e-5, .0001764126355, 8.820936637e-5, 0, -1.942813105e-5,
])

export const SMARTNET_VAD_FILTER_DELAY_SAMPLES = 31

/** Continuous causal 48 kHz -> 16 kHz conversion for the classifier input only. */
export class SmartNetVadResampler {
  private readonly history = new Float64Array(TAPS.length)
  private write = 0

  reset(): void { this.history.fill(0); this.write = 0 }

  // Chunks must cover complete decimation groups; 1536-sample VAD blocks do.
  // Phase selects the newest sample in each group; phase 1 supports delay compensation.
  process(input: Float32Array, output: Float32Array, phase = 0): void {
    if (input.length % 3 !== 0 || output.length !== input.length / 3) throw Error('VAD resampler shape mismatch')
    if (!Number.isInteger(phase) || phase < 0 || phase > 2) throw Error('VAD resampler phase mismatch')
    let outputIndex = 0
    for (let i = 0; i < input.length; i++) {
      this.history[this.write] = input[i]
      if (i % 3 === phase) {
        let value = 0, at = this.write
        for (let k = 0; k < TAPS.length; k++) {
          value += TAPS[k] * this.history[at]
          if (--at < 0) at = TAPS.length - 1
        }
        output[outputIndex++] = value
      }
      if (++this.write === TAPS.length) this.write = 0
    }
  }
}
