const N: i32 = 4096
const HALF: i32 = 2048
const FIRST: i32 = 26
const LAST: i32 = 597
const MAX_GAINS: i32 = LAST - FIRST + 1

let reference = new Float32Array(N)
let incoming = new Float32Array(N)
let predictionInput = new Float32Array(480)
let incomingInput = new Float32Array(480)
let window = new Float32Array(N)
let pr = new Float32Array(N)
let pi = new Float32Array(N)
let xr = new Float32Array(N)
let xi = new Float32Array(N)
let power = new Float64Array(HALF + 1)
let gains = new Float64Array(MAX_GAINS)
let reverse = new Uint32Array(N)
let cos = new Float32Array(HALF)
let sin = new Float32Array(HALF)
let cursor: i32 = 0
let frames: i32 = 0
let votes: i32 = 0
let recovery: i32 = 0
let absent: bool = false
let peaks: i32 = 0
let quartile25: f64 = 1
let median: f64 = 1
let quartile75: f64 = 1

for (let i: i32 = 0; i < N; i++) {
  let value: i32 = 0
  for (let bit: i32 = 0; bit < 12; bit++) {
    if (i & (1 << bit)) value |= 1 << (11 - bit)
  }
  reverse[i] = u32(value)
}

function fft(real: Float32Array, imag: Float32Array, inverse: bool): void {
  for (let i: i32 = 0; i < N; i++) {
    const j: i32 = i32(unchecked(reverse[i]))
    if (j > i) {
      let tmp: f32 = unchecked(real[i]); real[i] = unchecked(real[j]); real[j] = tmp
      tmp = unchecked(imag[i]); imag[i] = unchecked(imag[j]); imag[j] = tmp
    }
  }
  for (let len: i32 = 2; len <= N; len <<= 1) {
    const half: i32 = len >> 1
    const step: i32 = N / len
    for (let base: i32 = 0; base < N; base += len) {
      for (let k: i32 = 0; k < half; k++) {
        const twiddle: i32 = k * step
        const wr: f64 = f64(unchecked(cos[twiddle]))
        const wi: f64 = inverse ? -f64(unchecked(sin[twiddle])) : f64(unchecked(sin[twiddle]))
        const a: i32 = base + k
        const b: i32 = a + half
        const ar: f64 = f64(unchecked(real[a])), ai: f64 = f64(unchecked(imag[a]))
        const br: f64 = f64(unchecked(real[b])), bi: f64 = f64(unchecked(imag[b]))
        const tr: f64 = br * wr - bi * wi
        const ti: f64 = br * wi + bi * wr
        real[b] = f32(ar - tr)
        imag[b] = f32(ai - ti)
        real[a] = f32(ar + tr)
        imag[a] = f32(ai + ti)
      }
    }
  }
}

function sortGains(count: i32): void {
  let lo: i32 = 0
  let hi: i32 = count - 1
  while (lo < hi) {
    const pivot: f64 = unchecked(gains[(lo + hi) >> 1])
    let i: i32 = lo, j: i32 = hi
    while (i <= j) {
      while (unchecked(gains[i]) < pivot) i++
      while (unchecked(gains[j]) > pivot) j--
      if (i <= j) {
        const tmp: f64 = unchecked(gains[i]); gains[i] = unchecked(gains[j]); gains[j] = tmp
        i++; j--
      }
    }
    if (lo < j) hi = j
    else { lo = i; hi = count - 1 }
  }
}

function quantile(count: i32, q: f64): f64 {
  const at: f64 = q * f64(count - 1)
  const lo: i32 = i32(floor(at)), hi: i32 = i32(ceil(at))
  const a: f64 = unchecked(gains[lo]), b: f64 = unchecked(gains[hi])
  return a + (b - a) * (at - f64(lo))
}

export function reset(): void {
  reference.fill(0); incoming.fill(0)
  cursor = 0; frames = 0; votes = 0; recovery = 0
  absent = false; peaks = 0; quartile25 = 1; median = 1; quartile75 = 1
}

export function predictionAddress(): usize { return changetype<usize>(predictionInput.buffer) }
export function incomingAddress(): usize { return changetype<usize>(incomingInput.buffer) }
export function windowAddress(): usize { return changetype<usize>(window.buffer) }
export function cosAddress(): usize { return changetype<usize>(cos.buffer) }
export function sinAddress(): usize { return changetype<usize>(sin.buffer) }
export function getAbsent(): i32 { return absent ? 1 : 0 }
export function getPeaks(): i32 { return peaks }
export function getQuartile25(): f64 { return quartile25 }
export function getMedian(): f64 { return median }
export function getQuartile75(): f64 { return quartile75 }

export function update(precise: bool): i32 {
  for (let i: i32 = 0; i < 480; i++) {
    reference[cursor] = unchecked(predictionInput[i]); incoming[cursor] = unchecked(incomingInput[i])
    cursor++
    if (cursor === N) cursor = 0
  }
  frames++
  if (!precise) { absent = false; votes = 0; recovery = 0; return 0 }
  if (frames < 9 || frames % 4 != 0) return absent ? 1 : 0
  pi.fill(0); xi.fill(0)
  let at: i32 = cursor
  for (let i: i32 = 0; i < N; i++) {
    pr[i] = f32(f64(unchecked(reference[at])) * f64(unchecked(window[i])))
    xr[i] = f32(f64(unchecked(incoming[at])) * f64(unchecked(window[i])))
    at++
    if (at === N) at = 0
  }
  fft(pr, pi, false); fft(xr, xi, false)
  let maximum: f64 = 0
  for (let k: i32 = FIRST - 1; k <= LAST + 1; k++) {
    const p: f64 = f64(unchecked(pr[k])) * f64(unchecked(pr[k])) + f64(unchecked(pi[k])) * f64(unchecked(pi[k]))
    power[k] = p
    if (k >= FIRST && k <= LAST && p > maximum) maximum = p
  }
  let count: i32 = 0
  if (maximum > 1e-12) {
    for (let k: i32 = FIRST; k <= LAST; k++) {
      const p: f64 = unchecked(power[k])
      if (p > maximum * .001 && p > unchecked(power[k - 1]) && p >= unchecked(power[k + 1])) {
        gains[count++] = (f64(unchecked(xr[k])) * f64(unchecked(pr[k])) + f64(unchecked(xi[k])) * f64(unchecked(pi[k]))) / p
      }
    }
  }
  peaks = count
  if (count < 8) { votes = 0; recovery = 0; return absent ? 1 : 0 }
  sortGains(count)
  quartile25 = quantile(count, .25); median = quantile(count, .5); quartile75 = quantile(count, .75)
  const missing: bool = quartile75 < .15 && median < .05 && quartile25 <= .02
  const returned: bool = quartile25 > .2 || (quartile25 > .05 && quartile75 - quartile25 < .05)
  votes = missing ? votes + 1 : 0
  recovery = returned ? recovery + 1 : 0
  const decisive: bool = count >= 24 && quartile75 < .1 && median < .025 && quartile25 < 0
  if (decisive || votes >= 2) absent = true
  else if (recovery >= 2) absent = false
  return absent ? 1 : 0
}
