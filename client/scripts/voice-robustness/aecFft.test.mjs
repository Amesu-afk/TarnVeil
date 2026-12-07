import test from 'node:test'
import assert from 'node:assert/strict'
import { Fft } from './aecFft.ts'

function dft(re, im, inverse = false) {
  const n = re.length
  const outRe = new Float64Array(n), outIm = new Float64Array(n)
  const sign = inverse ? 1 : -1
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const angle = sign * 2 * Math.PI * k * t / n
      const cos = Math.cos(angle), sin = Math.sin(angle)
      outRe[k] += re[t] * cos - im[t] * sin
      outIm[k] += re[t] * sin + im[t] * cos
    }
  }
  return { re: outRe, im: outIm }
}

test('research AEC FFT matches a direct DFT without implicit normalization', () => {
  for (const size of [8, 32, 512]) {
    const re = Float32Array.from({ length: size }, (_, i) => Math.sin(i * .37) + .2 * Math.cos(i * .11))
    const im = Float32Array.from({ length: size }, (_, i) => .1 * Math.sin(i * .23))
    const expected = dft(re, im)
    const actualRe = re.slice(), actualIm = im.slice()
    new Fft(size).transform(actualRe, actualIm)
    for (let i = 0; i < size; i++) {
      assert.ok(Math.abs(actualRe[i] - expected.re[i]) < 2e-4)
      assert.ok(Math.abs(actualIm[i] - expected.im[i]) < 2e-4)
    }
  }
})

test('inverse transform round-trips when the caller applies the FFT normalization', () => {
  const size = 512
  const re = Float32Array.from({ length: size }, (_, i) => .3 * Math.sin(i * .07))
  const im = new Float32Array(size)
  const originalRe = re.slice(), originalIm = im.slice()
  const fft = new Fft(size)
  fft.transform(re, im)
  fft.transform(re, im, true)
  for (let i = 0; i < size; i++) {
    re[i] /= size; im[i] /= size
    assert.ok(Math.abs(re[i] - originalRe[i]) < 1e-6)
    assert.ok(Math.abs(im[i] - originalIm[i]) < 1e-6)
  }
})
