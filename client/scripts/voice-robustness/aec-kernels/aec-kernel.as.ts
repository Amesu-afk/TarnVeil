const HOP: i32 = 480
const N: i32 = 1024
const PARTS: i32 = 12

let filtersRe = new Float32Array(PARTS * N)
let filtersIm = new Float32Array(PARTS * N)
let inputsRe = new Float32Array(PARTS * N)
let inputsIm = new Float32Array(PARTS * N)
let re = new Float32Array(N)
let im = new Float32Array(N)
let errorRe = new Float32Array(N)
let errorIm = new Float32Array(N)
let gradientRe = new Float32Array(N)
let gradientIm = new Float32Array(N)
let gradient2Re = new Float32Array(N)
let gradient2Im = new Float32Array(N)
let packedRe = new Float32Array(N)
let packedIm = new Float32Array(N)
let power = new Float32Array(N)
let input = new Float32Array(HOP)
let block = new Float32Array(HOP * 2)
let output = new Float32Array(HOP)
let prediction = new Float32Array(HOP)
let residual = new Float32Array(HOP)
let stats = new Float64Array(7)
let reverse = new Uint32Array(N)
let cos = new Float32Array(N / 2)
let sin = new Float32Array(N / 2)
let cursor: i32 = 0
let cross: f64 = 0
let predictedPower: f64 = 0

for (let i: i32 = 0; i < N; i++) {
  let value: i32 = 0
  for (let bit: i32 = 0; bit < 10; bit++) {
    if (i & (1 << bit)) value |= 1 << (9 - bit)
  }
  reverse[i] = u32(value)
}

function fftMode(real: Float32Array, imag: Float32Array, realOffset: i32, imagOffset: i32, inverse: bool, mode: i32, filterOffset: i32): void {
  for (let i: i32 = 0; i < N; i++) {
    const j: i32 = i32(unchecked(reverse[i]))
    if (j > i) {
      let tmp: f32 = unchecked(real[realOffset + i]); real[realOffset + i] = unchecked(real[realOffset + j]); real[realOffset + j] = tmp
      tmp = unchecked(imag[imagOffset + i]); imag[imagOffset + i] = unchecked(imag[imagOffset + j]); imag[imagOffset + j] = tmp
    }
  }
  for (let len: i32 = 2; len <= N; len <<= 1) {
    const half: i32 = len >> 1
    const step: i32 = N / len
    if (len === N && mode !== 0) {
      for (let k: i32 = 0; k < half; k++) {
        const wr: f64 = f64(unchecked(cos[k]))
        const wi: f64 = inverse ? -f64(unchecked(sin[k])) : f64(unchecked(sin[k]))
        const a: i32 = realOffset + k
        const b: i32 = a + half
        const ia: i32 = imagOffset + k
        const ib: i32 = ia + half
        const ar: f64 = f64(unchecked(real[a])), br: f64 = f64(unchecked(real[b]))
        if (mode === 1) {
          const bi: f64 = f64(unchecked(imag[ib]))
          const tr: f64 = br * wr - bi * wi
          real[a] = a - realOffset < HOP ? f32(ar + tr) : 0
          real[b] = b - realOffset < HOP ? f32(ar - tr) : 0
        } else if (mode === 2) {
          const ai: f64 = f64(unchecked(imag[ia])), bi: f64 = f64(unchecked(imag[ib]))
          const tr: f64 = br * wr - bi * wi
          const ti: f64 = br * wi + bi * wr
          const gr: f32 = f32(ar + tr), gi: f32 = f32(ai + ti)
          filtersRe[filterOffset + a - realOffset] = f32(f64(unchecked(filtersRe[filterOffset + a - realOffset])) + f64(gr))
          filtersIm[filterOffset + a - realOffset] = f32(f64(unchecked(filtersIm[filterOffset + a - realOffset])) + f64(gi))
          const gr2: f32 = f32(ar - tr), gi2: f32 = f32(ai - ti)
          filtersRe[filterOffset + b - realOffset] = f32(f64(unchecked(filtersRe[filterOffset + b - realOffset])) + f64(gr2))
          filtersIm[filterOffset + b - realOffset] = f32(f64(unchecked(filtersIm[filterOffset + b - realOffset])) + f64(gi2))
        } else {
          const ai: f64 = f64(unchecked(imag[ia])), bi: f64 = f64(unchecked(imag[ib]))
          const tr: f64 = br * wr - bi * wi
          const ti: f64 = br * wi + bi * wr
          real[a] = a - realOffset < HOP ? f32(ar + tr) : 0
          imag[ia] = ia - imagOffset < HOP ? f32(ai + ti) : 0
          real[b] = b - realOffset < HOP ? f32(ar - tr) : 0
          imag[ib] = ib - imagOffset < HOP ? f32(ai - ti) : 0
        }
      }
      if (mode === 1) imag.fill(0)
      break
    }
    for (let base: i32 = 0; base < N; base += len) {
      for (let k: i32 = 0; k < half; k++) {
        const twiddle: i32 = k * step
        const wr: f64 = f64(unchecked(cos[twiddle]))
        const wi: f64 = inverse ? -f64(unchecked(sin[twiddle])) : f64(unchecked(sin[twiddle]))
        const a: i32 = base + k
        const b: i32 = a + half
        const ar: f64 = f64(unchecked(real[realOffset + a])), ai: f64 = f64(unchecked(imag[imagOffset + a]))
        const br: f64 = f64(unchecked(real[realOffset + b])), bi: f64 = f64(unchecked(imag[imagOffset + b]))
        const tr: f64 = br * wr - bi * wi
        const ti: f64 = br * wi + bi * wr
        real[realOffset + b] = f32(ar - tr)
        imag[imagOffset + b] = f32(ai - ti)
        real[realOffset + a] = f32(ar + tr)
        imag[imagOffset + a] = f32(ai + ti)
      }
    }
  }
}

@inline function fft(real: Float32Array, imag: Float32Array, realOffset: i32, imagOffset: i32, inverse: bool): void {
  fftMode(real, imag, realOffset, imagOffset, inverse, 0, 0)
}

function clearFilter(): void {
  filtersRe.fill(0); filtersIm.fill(0)
  inputsRe.fill(0); inputsIm.fill(0)
  cross = 0; predictedPower = 0
}

export function reset(): void {
  clearFilter()
  cursor = 0
  prediction.fill(0); residual.fill(0); output.fill(0)
  stats.fill(0)
}

export function clear(): void { clearFilter() }

export function configure(tap: i32, gain: f64): void {
  clearFilter()
  filtersRe[tap] = f32(gain)
  fft(filtersRe, filtersIm, 0, 0, false)
}

export function inputAddress(): usize { return changetype<usize>(input.buffer) }
export function blockAddress(): usize { return changetype<usize>(block.buffer) }
export function outputAddress(): usize { return changetype<usize>(output.buffer) }
export function predictionAddress(): usize { return changetype<usize>(prediction.buffer) }
export function residualAddress(): usize { return changetype<usize>(residual.buffer) }
export function statsAddress(): usize { return changetype<usize>(stats.buffer) }
export function cosAddress(): usize { return changetype<usize>(cos.buffer) }
export function sinAddress(): usize { return changetype<usize>(sin.buffer) }

export function predict(frozen: bool): void {
  const xrOffset: i32 = cursor * N
  const xiOffset: i32 = cursor * N
  for (let k: i32 = 0; k < N; k++) { inputsRe[xrOffset + k] = 0; inputsIm[xiOffset + k] = 0 }
  for (let i: i32 = 0; i < HOP * 2; i++) inputsRe[xrOffset + i] = unchecked(block[i])
  fft(inputsRe, inputsIm, xrOffset, xiOffset, false)
  for (let k: i32 = 0; k < N; k++) {
    let rr: f64 = 0, ii: f64 = 0, pp: f64 = 1e-8
    for (let p: i32 = 0; p < PARTS; p++) {
      let n: i32 = cursor - p
      if (n < 0) n += PARTS
      const at: i32 = n * N + k
      const ar: f64 = f64(unchecked(inputsRe[at])), ai: f64 = f64(unchecked(inputsIm[at]))
      const hr: f64 = f64(unchecked(filtersRe[p * N + k])), hi: f64 = f64(unchecked(filtersIm[p * N + k]))
      rr = f64(f32(rr + (ar * hr - ai * hi)))
      ii = f64(f32(ii + (ar * hi + ai * hr)))
      pp = f64(f32(pp + (ar * ar + ai * ai)))
    }
    re[k] = f32(rr); im[k] = f32(ii); power[k] = f32(pp)
  }
  fft(re, im, 0, 0, true)
  let blockCross: f64 = 0, blockPredicted: f64 = 0, inputPower: f64 = 0, residualPower: f64 = 0
  errorRe.fill(0); errorIm.fill(0)
  for (let i: i32 = 0; i < HOP; i++) {
    const estimate: f32 = f32(f64(unchecked(re[HOP + i])) / f64(N))
    const incoming: f64 = f64(unchecked(input[i]))
    blockCross += f64(estimate) * incoming
    blockPredicted += f64(estimate) * f64(estimate)
    const err: f32 = f32(incoming - f64(estimate))
    errorRe[HOP + i] = err
    residual[i] = err
    inputPower += incoming * incoming
    residualPower += f64(err) * f64(err)
    prediction[i] = estimate
  }
  if (!frozen) {
    cross += .025 * (blockCross - cross)
    predictedPower += .025 * (blockPredicted - predictedPower)
  }
  stats[0] = cross; stats[1] = predictedPower; stats[2] = inputPower; stats[3] = residualPower
  stats[4] = blockCross; stats[5] = blockPredicted
}

export function finish(oldTrust: f64, newTrust: f64, incomingZero: bool): i32 {
  let invalid: bool = false
  let removedPower: f64 = 0
  for (let i: i32 = 0; i < HOP; i++) {
    const gain: f64 = abs(newTrust - oldTrust) > .1 ? oldTrust + (newTrust - oldTrust) * f64(i + 1) / f64(HOP) : newTrust
    const removed: f64 = f64(unchecked(prediction[i])) * gain
    removedPower += removed * removed
    const value: f32 = f32(f64(unchecked(input[i])) - removed)
    output[i] = value
    if (!isFinite<f64>(f64(value)) || abs(f64(value)) > 2) invalid = true
  }
  if (invalid) {
    output.set(input)
    stats[6] = 0
    return 0
  }
  stats[6] = removedPower
  if (incomingZero) output.fill(0)
  return 1
}

export function adapt(doLearn: bool): void {
  if (doLearn) {
    fft(errorRe, errorIm, 0, 0, false)
    for (let p: i32 = 0; p < PARTS / 2; p++) {
      const q: i32 = p + PARTS / 2
      let n: i32 = cursor - p
      if (n < 0) n += PARTS
      let m: i32 = cursor - q
      if (m < 0) m += PARTS
      const arOffset: i32 = n * N, brOffset: i32 = m * N
      for (let k: i32 = 0; k < N; k++) {
        const mu: f64 = .65 / f64(unchecked(power[k]))
        gradientRe[k] = f32(mu * (f64(unchecked(inputsRe[arOffset + k])) * f64(unchecked(errorRe[k])) + f64(unchecked(inputsIm[arOffset + k])) * f64(unchecked(errorIm[k]))))
        gradientIm[k] = f32(mu * (f64(unchecked(inputsRe[arOffset + k])) * f64(unchecked(errorIm[k])) - f64(unchecked(inputsIm[arOffset + k])) * f64(unchecked(errorRe[k]))))
        gradient2Re[k] = f32(mu * (f64(unchecked(inputsRe[brOffset + k])) * f64(unchecked(errorRe[k])) + f64(unchecked(inputsIm[brOffset + k])) * f64(unchecked(errorIm[k]))))
        gradient2Im[k] = f32(mu * (f64(unchecked(inputsRe[brOffset + k])) * f64(unchecked(errorIm[k])) - f64(unchecked(inputsIm[brOffset + k])) * f64(unchecked(errorRe[k]))))
        packedRe[k] = f32(f64(unchecked(gradientRe[k])) - f64(unchecked(gradient2Im[k])))
        packedIm[k] = f32(f64(unchecked(gradientIm[k])) + f64(unchecked(gradient2Re[k])))
      }
      fftMode(packedRe, packedIm, 0, 0, true, 3, 0)
      for (let k: i32 = 0; k < HOP; k++) {
        packedRe[k] = f32(f64(unchecked(packedRe[k])) / f64(N))
        packedIm[k] = f32(f64(unchecked(packedIm[k])) / f64(N))
      }
      fftMode(packedRe, packedIm, 0, 0, false, 0, 0)
      const fr: i32 = p * N, fi: i32 = q * N
      for (let k: i32 = 0; k < N; k++) {
        const rk: i32 = k === 0 ? 0 : N - k
        const a: f64 = f64(unchecked(packedRe[k])), b: f64 = f64(unchecked(packedIm[k]))
        const c: f64 = f64(unchecked(packedRe[rk])), d: f64 = f64(unchecked(packedIm[rk]))
        const xre: f32 = f32((a + c) * .5), xim: f32 = f32((b - d) * .5)
        const yre: f32 = f32((b + d) * .5), yim: f32 = f32((c - a) * .5)
        filtersRe[fr + k] = f32(f64(unchecked(filtersRe[fr + k])) + f64(xre))
        filtersIm[fr + k] = f32(f64(unchecked(filtersIm[fr + k])) + f64(xim))
        filtersRe[fi + k] = f32(f64(unchecked(filtersRe[fi + k])) + f64(yre))
        filtersIm[fi + k] = f32(f64(unchecked(filtersIm[fi + k])) + f64(yim))
      }
    }
  }
  cursor++
  if (cursor === PARTS) cursor = 0
}
