// Research: recognize an isolated, NN-suppressed leading edge before its main peak.
// Uses only current/past spectra. Does not add audio buffering or alter NN state.
import { Fft } from '../../src/lib/audio/gtcrnDsp'
export const releaseParameters = Object.freeze({
  precursorCrestMin: 4, mainCrestMin: 6, slewRatioMin: .3,
  recognizedRatioMax: .25, reopenedRatioMin: .5,
  onsetPowerJumpMin: 8, knownOverlapSamples: 272, maskMagnitudeCap: .25,
  historySubframes: 1,
})
export class SmartNetImpulseReleaseV3 {
  private readonly fft = new Fft(512)
  private readonly re = new Float32Array(512)
  private readonly im = new Float32Array(512)
  private previousPrecursor = false
  private previousPower = 0
  heldSubframes = 0
  heldBins = 0
  reset(): void {
    this.previousPrecursor = false
    this.previousPower = 0
    this.heldSubframes = this.heldBins = 0
  }
  apply(input: Float32Array, output: Float32Array): void {
    if (input.length !== 1028 || output.length !== 1028) throw Error('Impulse spectrum shape')
    for (let sub = 0; sub < 2; sub++) {
      const base = sub * 514
      let inputPower = 0, outputPower = 0
      for (let bin = 0; bin < 257; bin++) {
        const at = base + bin * 2, xr = input[at], xi = input[at + 1]
        inputPower += xr * xr + xi * xi
        outputPower += output[at] ** 2 + output[at + 1] ** 2
        this.re[bin] = xr
        this.im[bin] = xi
        if (bin > 0 && bin < 256) {
          this.re[512 - bin] = xr
          this.im[512 - bin] = -xi
        }
      }
      this.fft.transform(this.re, this.im, true)
      let sumSquares = 0, peak = 0, peakAt = 0, slew = 0, previous = 0
      for (let i = 0; i < 512; i++) {
        const value = this.re[i] / 512
        sumSquares += value * value
        if (Math.abs(value) > peak) { peak = Math.abs(value); peakAt = i }
        if (i) slew = Math.max(slew, Math.abs(value - previous))
        previous = value
      }
      const crest = peak / Math.max(Math.sqrt(sumSquares / 512), 1e-12)
      const slewRatio = slew / Math.max(peak, 1e-12)
      const ratio = Math.sqrt(outputPower / Math.max(inputPower, 1e-24))
      // Require an isolated rise, rather than a crest during ongoing low-level speech.
      // A precursor can have lower crest because its main peak is not in that window yet.
      const precursor = inputPower > 1e-16 && crest > 4 && slewRatio > .3 && ratio <= .25
        && inputPower > this.previousPower * 8
      if (this.previousPrecursor && crest > 6 && slewRatio > .3 && ratio > .5 && peakAt < 272) {
        let held = 0
        for (let bin = 0; bin < 257; bin++) {
          const at = base + bin * 2, p = input[at] ** 2 + input[at + 1] ** 2
          const q = output[at] ** 2 + output[at + 1] ** 2
          if (p <= 1e-24 || q <= p * .0625) continue
          const gain = .25 / Math.sqrt(q / p)
          output[at] *= gain
          output[at + 1] *= gain
          held++
        }
        if (held) { this.heldSubframes++; this.heldBins += held }
      }
      this.previousPrecursor = precursor
      this.previousPower = inputPower
    }
  }
}
