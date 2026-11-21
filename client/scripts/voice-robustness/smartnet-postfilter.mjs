// Research-only extra attenuation before the existing quiet guard.
// Curve follows DeepFilterNet's post-filter (MIT), not a new neural model:
// https://github.com/Rikorose/DeepFilterNet/blob/main/DeepFilterNet/df/deepfilternet3.py
export function sharpenEstimatedNoise(input, output, beta) {
  if (input.length !== output.length || input.length % 2) throw Error('Complex spectrum shape')
  if (!Number.isFinite(beta) || beta < 0) throw Error('Nonnegative finite beta required')
  if (beta === 0) return
  for (let i = 0; i < output.length; i += 2) {
    const xr=input[i],xi=input[i+1],yr=output[i],yi=output[i+1]
    const raw=xr*xr+xi*xi,enhanced=yr*yr+yi*yi
    // Preserve equal/boosted bins and exact zero input/output. No added energy.
    if (raw <= 1e-24 || enhanced >= raw) continue
    const gain=Math.max(1e-12,Math.min(1,Math.sqrt(enhanced/raw)))
    const sine=Math.max(1e-12,Math.sin(Math.PI*gain/2))
    const factor=(1+beta)/(1+beta/(sine*sine))
    output[i]=yr*factor;output[i+1]=yi*factor
  }
}
