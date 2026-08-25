import {
  SMARTNET_FINE_BINS,
  SMARTNET_FINE_HOP,
  SMARTNET_RATE,
  SMARTNET_SUBFRAMES,
} from './smartnetDsp'

// Даёт маске заглянуть на один короткий кадр вперёд.
//
// Модель каузальна: кадр она закрывает, не зная будущего, а щелчок входит в окно
// анализа постепенно. Замер 2026-08-15 показал, что от этого страдает АТАКА
// сильнее хвоста - маска приходит, когда щелчок уже прозвучал. Тут выход
// задерживается на один короткий кадр, и там, где СЛЕДУЮЩИЙ кадр модель
// придавила глубже, текущий придавливается так же:
//
//   g(f) = |E(f)| / |X(f)|                    - во сколько модель ослабила полосу
//   Ẽ(f) = E(f) · min(1, g_next(f) / g(f))^сила
//
// Дополнительного инференса это не стоит вовсе - только задержки.
//
// Замер по восьми источникам на v54 (медианы, боевой тракт с ClickSuppressorV2):
//
//   сила  поверх речи  побед против прода  в паузе  SI-SDR чистой речи
//   ----  -----------  ------------------  -------  ------------------
//   нет          6.2                  8/8     38.9                17.8
//   0.5          6.2                  8/8     42.8                17.7
//   1.0          6.2                  7/8     42.9                17.5
//
// Взято 0.5: в паузах почти весь выигрыш полной силы, а прозрачности стоит 0.1 дБ
// вместо 0.3, и побед против прода на одну больше. Прод для сравнения: 4.5 / 41.2 / 18.2.
//
// ПРОВЕРЕНО И ОТБРОШЕНО: занимать только там, где сосед придавлен заметно глубже
// (порог 0.5 / 0.25 / 0.1). Прозрачность держит, но теряет почти весь выигрыш
// поверх речи - 2 победы из 8 против 5. Приём работает по всему сигналу, а не на
// щелчке, и цена его от пользы неотделима.
export const MASK_LOOKAHEAD_STRENGTH = 0.5
export const MASK_LOOKAHEAD_DELAY_SAMPLES = SMARTNET_FINE_HOP
export const MASK_LOOKAHEAD_DELAY_MS = (SMARTNET_FINE_HOP / SMARTNET_RATE) * 1000

// Полосы, где модель почти ничего не пропустила, дают отношение из двух почти
// нулей. Пол ставится по входу: где входа нет, занимать не у чего.
const FLOOR = 1e-7

export class SmartNetMaskLookahead {
  private readonly pending = new Float32Array(SMARTNET_FINE_BINS * 2)
  private readonly pendingGain = new Float32Array(SMARTNET_FINE_BINS)
  private readonly gain = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS)

  constructor(private readonly strength: number = MASK_LOOKAHEAD_STRENGTH) {}

  reset(): void {
    this.pending.fill(0)
    this.pendingGain.fill(0)
    this.gain.fill(0)
  }

  /**
   * Принимает выход модели и её вход на короткой сетке, отдаёт тот же выход,
   * задержанный ровно на один короткий кадр и придавленный по соседу справа.
   * Все три массива - [подкадры * полосы * 2].
   */
  process(enhanced: Float32Array, input: Float32Array, output: Float32Array): void {
    const stride = SMARTNET_FINE_BINS * 2
    if (
      enhanced.length !== SMARTNET_SUBFRAMES * stride ||
      input.length !== SMARTNET_SUBFRAMES * stride ||
      output.length !== SMARTNET_SUBFRAMES * stride
    ) {
      throw new Error('SmartNet mask lookahead shape mismatch')
    }
    for (let sub = 0; sub < SMARTNET_SUBFRAMES; sub++) {
      const base = sub * stride
      for (let bin = 0; bin < SMARTNET_FINE_BINS; bin++) {
        const outgoing = Math.hypot(enhanced[base + bin * 2], enhanced[base + bin * 2 + 1])
        const incoming = Math.hypot(input[base + bin * 2], input[base + bin * 2 + 1])
        this.gain[sub * SMARTNET_FINE_BINS + bin] = outgoing / Math.max(incoming, FLOOR)
      }
    }
    // Кадр, придержанный с прошлого вызова, занимает у ПЕРВОГО из новых; первый
    // новый - у второго; второй уходит в задержку и дождётся следующего вызова.
    this.emit(this.pending, this.pendingGain, 0, this.gain, 0, output, 0)
    for (let sub = 0; sub + 1 < SMARTNET_SUBFRAMES; sub++) {
      this.emit(enhanced, this.gain, sub, this.gain, sub + 1, output, sub + 1)
    }
    const last = SMARTNET_SUBFRAMES - 1
    this.pending.set(enhanced.subarray(last * stride, (last + 1) * stride))
    this.pendingGain.set(
      this.gain.subarray(last * SMARTNET_FINE_BINS, (last + 1) * SMARTNET_FINE_BINS))
  }

  private emit(
    source: Float32Array,
    ownGain: Float32Array,
    ownIndex: number,
    nextGain: Float32Array,
    nextIndex: number,
    output: Float32Array,
    outputIndex: number,
  ): void {
    const stride = SMARTNET_FINE_BINS * 2
    // `pending` хранится одним кадром, поэтому его смещение - ноль, а не ownIndex.
    const from = source.length === stride ? 0 : ownIndex * stride
    const ownBase = ownGain.length === SMARTNET_FINE_BINS ? 0 : ownIndex * SMARTNET_FINE_BINS
    const nextBase = nextIndex * SMARTNET_FINE_BINS
    const to = outputIndex * stride
    for (let bin = 0; bin < SMARTNET_FINE_BINS; bin++) {
      const own = ownGain[ownBase + bin]
      const ahead = nextGain[nextBase + bin]
      let ratio = own > FLOOR ? ahead / own : 1
      if (ratio > 1) ratio = 1
      if (ratio < 0) ratio = 0
      const scale = this.strength === 1 ? ratio : Math.pow(ratio, this.strength)
      output[to + bin * 2] = source[from + bin * 2] * scale
      output[to + bin * 2 + 1] = source[from + bin * 2 + 1] * scale
    }
  }
}
