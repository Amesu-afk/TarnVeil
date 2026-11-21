// Continuous attenuation oracle; clean/noise information is training-only.
export function attenuationOracle(fine, clean, logits, noiseSupport, budget = .15) {
  if (fine.length !== 1028 || clean.length !== 1028 || logits.length !== 1542) throw Error('Wrong fine/head shape')
  const enhancedDelta = new Float32Array(1028), target = new Float32Array(514), weights = new Float32Array(514)
  for (let sub = 0; sub < 2; sub++) {
    for (let bin = 0; bin < 257; bin++) {
      const j = sub * 257 + bin, at = j * 2, head = sub * 771 + bin
      const original = logits[head], q = Math.exp(-Math.log1p(Math.exp(original - 6)))
      target[j] = original
      const xr = fine[at], xi = fine[at + 1], sr = clean[at], si = clean[at + 1], power = xr * xr + xi * xi
      if (!power) continue
      weights[j] = Math.sqrt(Math.sqrt(power))
      if (!noiseSupport) continue
      const real = budget * Math.tanh(logits[head + 257]), imag = budget * Math.tanh(logits[head + 514])
      const optimal = Math.max(.0001, Math.min(.9999, (sr * xr + si * xi) / power - real))
      const error = gain => (xr * (gain + real) - xi * imag - sr) ** 2 + (xi * (gain + real) + xr * imag - si) ** 2
      if (error(optimal) >= error(q)) continue
      target[j] = 6 - Math.log(optimal / (1 - optimal))
      enhancedDelta[at] = xr * (optimal - q)
      enhancedDelta[at + 1] = xi * (optimal - q)
    }
  }
  return { enhancedDelta, target, weights }
}
