// Комплексное БПФ по основанию 2, на месте. Своё, потому что ради одного размера 512
// тянуть зависимость незачем, а в Worker всё равно нужен код без DOM.
//
// Раньше жило в gtcrnDsp.ts вместе с обвязкой удалённого каскада GTCRN. Оттуда его
// берут SmartNet (smartnetDsp.ts) и защита пауз (smartnetQuietProtection.ts).
export class Fft {
  private readonly cos: Float32Array
  private readonly sin: Float32Array
  private readonly reverse: Uint32Array

  constructor(private readonly size: number) {
    if ((size & (size - 1)) !== 0) throw new Error('Размер БПФ должен быть степенью двойки')
    this.cos = new Float32Array(size / 2)
    this.sin = new Float32Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / size)
      this.sin[i] = Math.sin((-2 * Math.PI * i) / size)
    }
    // Таблица перестановки бит: считаем один раз, дальше только читаем.
    const bits = Math.log2(size)
    this.reverse = new Uint32Array(size)
    for (let i = 0; i < size; i++) {
      let value = 0
      for (let bit = 0; bit < bits; bit++) if (i & (1 << bit)) value |= 1 << (bits - 1 - bit)
      this.reverse[i] = value
    }
  }

  // inverse=true считает обратное преобразование БЕЗ деления на N — делит вызывающий.
  transform(re: Float32Array, im: Float32Array, inverse = false): void {
    const n = this.size
    for (let i = 0; i < n; i++) {
      const j = this.reverse[i]
      if (j > i) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp
        tmp = im[i]; im[i] = im[j]; im[j] = tmp
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const twiddle = k * step
          const wr = this.cos[twiddle]
          const wi = inverse ? -this.sin[twiddle] : this.sin[twiddle]
          const a = i + k
          const b = a + len / 2
          const tr = re[b] * wr - im[b] * wi
          const ti = re[b] * wi + im[b] * wr
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
    }
  }
}
