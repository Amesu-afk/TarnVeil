const N: i32 = 4096
const HALF: i32 = 2048
const WINDOW: i32 = 512
const MAX_LAG: i32 = 2400
const HISTORY: i32 = 2912

let reference = new Float32Array(N)
let incoming = new Float32Array(N)
let xr = new Float32Array(N)
let xi = new Float32Array(N)
let yr = new Float32Array(N)
let yi = new Float32Array(N)
let inputReference = new Float32Array(480)
let inputIncoming = new Float32Array(480)
let energy = new Float64Array(HISTORY + 1)
let reverse = new Uint32Array(N)
let cos = new Float32Array(HALF)
let sin = new Float32Array(HALF)
let cursor: i32 = 0
let frames: i32 = 0
let accepted: i32 = 0
let previousDelay: i32 = -1
let correlation: f64 = 0
let delayMs: f64 = 0
let hasDelay: bool = false
let active: bool = false

for (let i: i32 = 0; i < N; i++) {
  let value: i32 = 0
  for (let bit: i32 = 0; bit < 12; bit++) {
    if (i & (1 << bit)) value |= 1 << (11 - bit)
  }
  reverse[i] = u32(value)
}

function fft(real: Float32Array, imag: Float32Array, inverse: bool): void {
  for (let i: i32 = 0; i < N; i++) {
    const j: i32 = i32(reverse[i])
    if (j > i) {
      let tmp: f32 = real[i]; real[i] = real[j]; real[j] = tmp
      tmp = imag[i]; imag[i] = imag[j]; imag[j] = tmp
    }
  }
  for (let len: i32 = 2; len <= N; len <<= 1) {
    const half: i32 = len >> 1
    const step: i32 = N / len
    for (let base: i32 = 0; base < N; base += len) {
      for (let k: i32 = 0; k < half; k++) {
        const twiddle: i32 = k * step
        const wr: f64 = f64(cos[twiddle])
        const wi: f64 = inverse ? -f64(sin[twiddle]) : f64(sin[twiddle])
        const a: i32 = base + k
        const b: i32 = a + half
        const ar: f64 = f64(real[a]), ai: f64 = f64(imag[a])
        const br: f64 = f64(real[b]), bi: f64 = f64(imag[b])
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

export function reset(): void {
  reference.fill(0); incoming.fill(0)
  cursor = 0; frames = 0; accepted = 0; previousDelay = -1
  correlation = 0; delayMs = 0; hasDelay = false; active = false
}

export function inputReferenceAddress(): usize { return changetype<usize>(inputReference.buffer) }
export function inputIncomingAddress(): usize { return changetype<usize>(inputIncoming.buffer) }
export function cosAddress(): usize { return changetype<usize>(cos.buffer) }
export function sinAddress(): usize { return changetype<usize>(sin.buffer) }
export function getCorrelation(): f64 { return correlation }
export function getAccepted(): i32 { return accepted }
export function getDelayMs(): f64 { return delayMs }
export function getHasDelay(): i32 { return hasDelay ? 1 : 0 }
export function getActive(): i32 { return active ? 1 : 0 }

export function update(): i32 {
  for (let start: i32 = 0; start < 480; start += 24) {
    let x: f64 = 0, y: f64 = 0
    for (let i: i32 = start; i < start + 24; i++) {
      x += f64(inputReference[i]); y += f64(inputIncoming[i])
    }
    reference[cursor] = f32(x / 24)
    incoming[cursor] = f32(y / 24)
    cursor++
    if (cursor === N) cursor = 0
  }
  frames++
  if (frames % 10 != 0 || frames < 150) return active ? 1 : 0
  xr.fill(0); xi.fill(0); yr.fill(0); yi.fill(0)
  let power: f64 = 0
  energy[0] = 0
  for (let i: i32 = 0; i < HISTORY; i++) {
    const v: f32 = reference[(cursor - HISTORY + i + 8192) % N]
    xr[i] = v
    energy[i + 1] = energy[i] + f64(v) * f64(v)
  }
  for (let i: i32 = 0; i < WINDOW; i++) {
    const v: f32 = incoming[(cursor - WINDOW + i + 8192) % N]
    yr[WINDOW - 1 - i] = v
    power += f64(v) * f64(v)
  }
  if (power < 1e-10) {
    active = false; accepted = 0; correlation = 0
    return 0
  }
  fft(xr, xi, false); fft(yr, yi, false)
  for (let i: i32 = 0; i < N; i++) {
    const re: f64 = f64(xr[i]) * f64(yr[i]) - f64(xi[i]) * f64(yi[i])
    xi[i] = f32(f64(xr[i]) * f64(yi[i]) + f64(xi[i]) * f64(yr[i]))
    xr[i] = f32(re)
  }
  fft(xr, xi, true)
  let best: f64 = 0
  let lag: i32 = 0
  for (let d: i32 = 0; d <= MAX_LAG; d++) {
    const start: i32 = MAX_LAG - d
    const norm: f64 = sqrt(power * (energy[start + WINDOW] - energy[start]))
    const score: f64 = norm > 1e-10 ? abs(f64(xr[start + WINDOW - 1]) / f64(N)) / norm : 0
    if (score > best) { best = score; lag = d }
  }
  correlation = best
  delayMs = f64(lag) / 2
  hasDelay = true
  const supported: bool = best >= .72
  accepted = supported ? (abs(lag - previousDelay) <= 60 ? accepted + 1 : 1) : 0
  previousDelay = lag
  active = accepted >= 4
  return active ? 1 : 0
}
