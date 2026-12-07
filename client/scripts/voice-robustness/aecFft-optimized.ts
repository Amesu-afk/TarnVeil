// Research-only radix-2 FFT with the historical arithmetic order preserved.
// Flattening the butterfly schedule removes per-transform index arithmetic and
// allocations; every butterfly still performs the same Float32 stores as
// ./aecFft.ts, so finite inputs remain sample-exact.
export class Fft {
  private readonly size: number
  private readonly swaps: Uint32Array
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly negSin: Float32Array

  constructor(size: number) {
    if ((size & (size - 1)) !== 0) throw new Error('Размер БПФ должен быть степенью двойки')
    this.size = size
    const swapCount = size / 2
    this.swaps = new Uint32Array(swapCount * 2)
    const bits = Math.log2(size)
    let swapAt = 0
    for (let i = 0; i < size; i++) {
      let reverse = 0
      for (let bit = 0; bit < bits; bit++) if (i & (1 << bit)) reverse |= 1 << (bits - 1 - bit)
      if (reverse > i) {
        this.swaps[swapAt++] = i
        this.swaps[swapAt++] = reverse
      }
    }
    this.swaps = this.swaps.subarray(0, swapAt)

    const butterflyCount = (size / 2) * bits
    this.cos = new Float32Array(butterflyCount)
    this.sin = new Float32Array(butterflyCount)
    this.negSin = new Float32Array(butterflyCount)
    const trigSize = size / 2
    const baseCos = new Float32Array(trigSize)
    const baseSin = new Float32Array(trigSize)
    for (let i = 0; i < trigSize; i++) {
      baseCos[i] = Math.cos((-2 * Math.PI * i) / size)
      baseSin[i] = Math.sin((-2 * Math.PI * i) / size)
    }
    let at = 0
    for (let len = 2; len <= size; len <<= 1) {
      const half = len / 2
      const step = size / len
      for (let base = 0; base < size; base += len) {
        for (let k = 0; k < half; k++) {
          const twiddle = k * step
          this.cos[at] = baseCos[twiddle]
          this.sin[at] = baseSin[twiddle]
          this.negSin[at] = -baseSin[twiddle]
          at++
        }
      }
    }
  }

  // inverse=true counts the inverse transform WITHOUT division by N.
  transform(re: Float32Array, im: Float32Array, inverse = false): void {
    const swaps = this.swaps
    for (let i = 0; i < swaps.length; i += 2) {
      const a = swaps[i], b = swaps[i + 1]
      let tmp = re[a]; re[a] = re[b]; re[b] = tmp
      tmp = im[a]; im[a] = im[b]; im[b] = tmp
    }
    const cos = this.cos
    const sin = inverse ? this.negSin : this.sin
    const n = this.size
    let offset = 0
    for (let len = 2; len <= n; len <<= 1) {
      const half = len / 2
      for (let base = 0; base < n; base += len) {
        let k = 0
        for (; k + 3 < half; k += 4) {
          let a = base + k, b = a + half
          let wr = cos[offset + k], wi = sin[offset + k]
          let tr = re[b] * wr - im[b] * wi
          let ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti

          a++; b++
          wr = cos[offset + k + 1]; wi = sin[offset + k + 1]
          tr = re[b] * wr - im[b] * wi
          ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti

          a++; b++
          wr = cos[offset + k + 2]; wi = sin[offset + k + 2]
          tr = re[b] * wr - im[b] * wi
          ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti

          a++; b++
          wr = cos[offset + k + 3]; wi = sin[offset + k + 3]
          tr = re[b] * wr - im[b] * wi
          ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
        for (; k < half; k++) {
          const a = base + k, b = a + half
          const wr = cos[offset + k], wi = sin[offset + k]
          const tr = re[b] * wr - im[b] * wi
          const ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
      offset += n / 2
    }
  }
}
