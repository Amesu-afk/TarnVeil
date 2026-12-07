const SIZE: i32 = 4096 + 57648
let reference = new Float32Array(SIZE)
let incoming = new Float32Array(4096)
let bestGain: f64 = 0

export function referenceAddress(): usize { return changetype<usize>(reference.buffer) }
export function incomingAddress(): usize { return changetype<usize>(incoming.buffer) }
export function getGain(): f64 { return bestGain }

export function refine(coarse: i32): i32 {
  const maximumDelay: i32 = coarse + 48
  let yy: f64 = 0
  for (let i: i32 = 0; i < 4096; i += 2) {
    const y: f64 = f64(unchecked(incoming[i]))
    yy += y * y
  }
  let best: f64 = 0
  let delay: i32 = coarse
  bestGain = 0
  const first: i32 = coarse - 48 < 0 ? 0 : coarse - 48
  for (let d: i32 = first; d <= coarse + 48; d++) {
    let xy: f64 = 0, xx: f64 = 0
    const offset: i32 = maximumDelay - d
    for (let i: i32 = 0; i < 4096; i += 2) {
      const x: f64 = f64(unchecked(reference[offset + i])), y: f64 = f64(unchecked(incoming[i]))
      xy += x * y; xx += x * x
    }
    const score: f64 = abs(xy) / max(sqrt(xx * yy), 1e-20)
    if (score > best) { best = score; delay = d; bestGain = xy / max(xx, 1e-20) }
  }
  return best > .65 ? delay : -1
}
