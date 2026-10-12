// Streaming STFT wrapper for TarnVeil SmartNet.
//
// The model was trained at 48 kHz with torch.stft(center=false), a 1024-point
// FFT, a periodic 960-sample Hann window and a 480-sample (10 ms) hop. Keep
// those values here as part of the model contract: changing any one of them
// makes a valid ONNX model sound wrong even though inference still succeeds.
import { Fft } from './gtcrnDsp'

export const SMARTNET_RATE = 48_000
export const SMARTNET_FRAME = 1024
export const SMARTNET_WINDOW = 960
export const SMARTNET_HOP = 480
// Bounded input catch-up after a delivery burst. This is not playback latency:
// playout keeps its clock and discards results whose source time has passed.
export const SMARTNET_MAX_PENDING_HOPS = 16
export const SMARTNET_BINS = SMARTNET_FRAME / 2 + 1

export function smartnetWindow(): Float32Array {
  const window = new Float32Array(SMARTNET_FRAME)
  const pad = (SMARTNET_FRAME - SMARTNET_WINDOW) / 2
  for (let i = 0; i < SMARTNET_WINDOW; i++) {
    // torch.hann_window is periodic by default, so the divisor is N, not N - 1.
    window[pad + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SMARTNET_WINDOW)
  }
  return window
}

// The framer is causal: every call appends one 10 ms hop, analyzes the latest
// 1024 samples and returns one normalized overlap-add hop. Its fixed algorithmic
// delay is SMARTNET_FRAME - SMARTNET_HOP samples (11.3 ms at 48 kHz).
export class SmartNetStft {
  private readonly window = smartnetWindow()
  private readonly fft = new Fft(SMARTNET_FRAME)
  private readonly input = new Float32Array(SMARTNET_FRAME)
  private readonly overlap = new Float32Array(SMARTNET_FRAME)
  private readonly denominator = new Float32Array(SMARTNET_FRAME)
  private readonly re = new Float32Array(SMARTNET_FRAME)
  private readonly im = new Float32Array(SMARTNET_FRAME)

  reset(): void {
    this.input.fill(0)
    this.overlap.fill(0)
    this.denominator.fill(0)
    this.re.fill(0)
    this.im.fill(0)
  }

  analyze(samples: Float32Array, spectrum: Float32Array): void {
    if (samples.length !== SMARTNET_HOP || spectrum.length !== SMARTNET_BINS * 2) {
      throw new Error('SmartNet STFT shape mismatch')
    }
    this.input.copyWithin(0, SMARTNET_HOP)
    this.input.set(samples, SMARTNET_FRAME - SMARTNET_HOP)
    for (let i = 0; i < SMARTNET_FRAME; i++) {
      this.re[i] = this.input[i] * this.window[i]
      this.im[i] = 0
    }
    this.fft.transform(this.re, this.im)
    for (let bin = 0; bin < SMARTNET_BINS; bin++) {
      spectrum[bin * 2] = this.re[bin]
      spectrum[bin * 2 + 1] = this.im[bin]
    }
  }

  synthesize(spectrum: Float32Array, output: Float32Array): void {
    if (spectrum.length !== SMARTNET_BINS * 2 || output.length !== SMARTNET_HOP) {
      throw new Error('SmartNet inverse STFT shape mismatch')
    }
    for (let bin = 0; bin < SMARTNET_BINS; bin++) {
      this.re[bin] = spectrum[bin * 2]
      this.im[bin] = spectrum[bin * 2 + 1]
      if (bin > 0 && bin < SMARTNET_BINS - 1) {
        this.re[SMARTNET_FRAME - bin] = spectrum[bin * 2]
        this.im[SMARTNET_FRAME - bin] = -spectrum[bin * 2 + 1]
      }
    }
    this.fft.transform(this.re, this.im, true)
    for (let i = 0; i < SMARTNET_FRAME; i++) {
      const window = this.window[i]
      this.overlap[i] += (this.re[i] / SMARTNET_FRAME) * window
      this.denominator[i] += window * window
    }
    for (let i = 0; i < SMARTNET_HOP; i++) {
      const weight = this.denominator[i]
      output[i] = weight > 1e-6 ? this.overlap[i] / weight : 0
    }
    this.overlap.copyWithin(0, SMARTNET_HOP)
    this.overlap.fill(0, SMARTNET_FRAME - SMARTNET_HOP)
    this.denominator.copyWithin(0, SMARTNET_HOP)
    this.denominator.fill(0, SMARTNET_FRAME - SMARTNET_HOP)
  }
}

// --- Подкадровая модель (v54 и далее) -----------------------------------------
//
// Она СМОТРИТ на то же длинное окно, а ОТВЕЧАЕТ на короткой сетке внутри него:
// 512-точечное преобразование, периодическое окно 480, шаг 240. Два коротких
// кадра целиком помещаются в тот же буфер 1024, что уже держит длинный анализ,
// поэтому вторая STFT не добавляет ни задержки, ни буфера - только счёт.
//
// Эти числа - часть контракта весов, ровно как и длинные выше. Экспорт кладёт их
// в сайдкар .json рядом с моделью; здесь они продублированы потому, что воркер
// сайдкар не качает, а разойтись они не могут молча: форма `fine_spectrum` в
// графе проверяется при первом же вызове.
export const SMARTNET_SUBFRAMES = 2
export const SMARTNET_FINE_FRAME = 512
export const SMARTNET_FINE_WINDOW = 480
export const SMARTNET_FINE_HOP = 240
export const SMARTNET_FINE_BINS = SMARTNET_FINE_FRAME / 2 + 1

export function smartnetFineWindow(): Float32Array {
  const window = new Float32Array(SMARTNET_FINE_FRAME)
  const pad = (SMARTNET_FINE_FRAME - SMARTNET_FINE_WINDOW) / 2
  for (let i = 0; i < SMARTNET_FINE_WINDOW; i++) {
    window[pad + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SMARTNET_FINE_WINDOW)
  }
  return window
}

// Analysis on both grids at once, synthesis on the short one.
//
// Deliberately a separate class rather than a mode on SmartNetStft: that one
// carries the shipping model and every silent divergence this project has had
// came from two chains sharing code until one of them quietly stopped matching.
export class SmartNetMultiresStft {
  private readonly window = smartnetWindow()
  private readonly fineWindow = smartnetFineWindow()
  private readonly fft = new Fft(SMARTNET_FRAME)
  private readonly fineFft = new Fft(SMARTNET_FINE_FRAME)
  private readonly input = new Float32Array(SMARTNET_FRAME)
  private readonly re = new Float32Array(SMARTNET_FRAME)
  private readonly im = new Float32Array(SMARTNET_FRAME)
  private readonly fineRe = new Float32Array(SMARTNET_FINE_FRAME)
  private readonly fineIm = new Float32Array(SMARTNET_FINE_FRAME)
  private readonly overlap = new Float32Array(SMARTNET_FINE_FRAME)
  private readonly denominator = new Float32Array(SMARTNET_FINE_FRAME)

  reset(): void {
    this.input.fill(0)
    this.overlap.fill(0)
    this.denominator.fill(0)
  }

  analyze(samples: Float32Array, spectrum: Float32Array, fine: Float32Array): void {
    if (
      samples.length !== SMARTNET_HOP ||
      spectrum.length !== SMARTNET_BINS * 2 ||
      fine.length !== SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2
    ) {
      throw new Error('SmartNet multires STFT shape mismatch')
    }
    this.input.copyWithin(0, SMARTNET_HOP)
    this.input.set(samples, SMARTNET_FRAME - SMARTNET_HOP)
    for (let i = 0; i < SMARTNET_FRAME; i++) {
      this.re[i] = this.input[i] * this.window[i]
      this.im[i] = 0
    }
    this.fft.transform(this.re, this.im)
    for (let bin = 0; bin < SMARTNET_BINS; bin++) {
      spectrum[bin * 2] = this.re[bin]
      spectrum[bin * 2 + 1] = this.im[bin]
    }
    // Короткий кадр s начинается на (s + 1) * 240 от начала буфера: кадр 0 сдвинут
    // на полшага внутрь длинного окна, кадр 1 - на целый. Оба кончаются внутри 1024.
    for (let sub = 0; sub < SMARTNET_SUBFRAMES; sub++) {
      const at = (sub + 1) * SMARTNET_FINE_HOP
      for (let i = 0; i < SMARTNET_FINE_FRAME; i++) {
        this.fineRe[i] = this.input[at + i] * this.fineWindow[i]
        this.fineIm[i] = 0
      }
      this.fineFft.transform(this.fineRe, this.fineIm)
      const base = sub * SMARTNET_FINE_BINS * 2
      for (let bin = 0; bin < SMARTNET_FINE_BINS; bin++) {
        fine[base + bin * 2] = this.fineRe[bin]
        fine[base + bin * 2 + 1] = this.fineIm[bin]
      }
    }
  }

  synthesize(fine: Float32Array, output: Float32Array): void {
    if (
      fine.length !== SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2 ||
      output.length !== SMARTNET_HOP
    ) {
      throw new Error('SmartNet multires inverse STFT shape mismatch')
    }
    for (let sub = 0; sub < SMARTNET_SUBFRAMES; sub++) {
      const base = sub * SMARTNET_FINE_BINS * 2
      for (let bin = 0; bin < SMARTNET_FINE_BINS; bin++) {
        this.fineRe[bin] = fine[base + bin * 2]
        this.fineIm[bin] = fine[base + bin * 2 + 1]
        if (bin > 0 && bin < SMARTNET_FINE_BINS - 1) {
          this.fineRe[SMARTNET_FINE_FRAME - bin] = fine[base + bin * 2]
          this.fineIm[SMARTNET_FINE_FRAME - bin] = -fine[base + bin * 2 + 1]
        }
      }
      this.fineFft.transform(this.fineRe, this.fineIm, true)
      for (let i = 0; i < SMARTNET_FINE_FRAME; i++) {
        const window = this.fineWindow[i]
        this.overlap[i] += (this.fineRe[i] / SMARTNET_FINE_FRAME) * window
        this.denominator[i] += window * window
      }
      for (let i = 0; i < SMARTNET_FINE_HOP; i++) {
        const weight = this.denominator[i]
        output[sub * SMARTNET_FINE_HOP + i] = weight > 1e-6 ? this.overlap[i] / weight : 0
      }
      this.overlap.copyWithin(0, SMARTNET_FINE_HOP)
      this.overlap.fill(0, SMARTNET_FINE_FRAME - SMARTNET_FINE_HOP)
      this.denominator.copyWithin(0, SMARTNET_FINE_HOP)
      this.denominator.fill(0, SMARTNET_FINE_FRAME - SMARTNET_FINE_HOP)
    }
  }
}

// Групповая задержка подкадрового синтеза БЕЗ заимствования маски: замерено импульсом
// (пик выхода отстаёт от входа) и подтверждено выравниванием SI-SDR — ровно 304 отсчёта
// (6.33 мс). С заимствованием было 544; после его отключения синтез отдаёт звук раньше.
export const SMARTNET_SUBFRAME_DELAY = 304

// Кольцо последних сырых отсчётов микрофона для аварийного прохода воркета.
//
// Когда обработанный блок опаздывает, воркет обязан что-то отдать в этот квант. Раньше
// он отдавал СВЕЖИЙ сырой вход — но обработанный поток отстаёт от входа на всю задержку
// тракта (синтез + очередь воркера, 16–40 мс), поэтому подмена свежим сырым звуком —
// это скачок во времени на эту задержку, слышимый как щелчок, да ещё и парный при
// возврате. Кольцо хранит сырой звук, чтобы отдать его ЗАДЕРЖАННЫМ ровно на ту же
// величину: тогда на подмене и возврате звук непрерывен, а не прыгает.
export class RawRing {
  private readonly buf: Float32Array
  private write = 0
  private filled = 0
  private totalWritten = 0

  constructor(capacity: number) {
    this.buf = new Float32Array(capacity)
  }

  reset(): void {
    this.write = 0
    this.filled = 0
    this.totalWritten = 0
    this.buf.fill(0)
  }

  push(block: Float32Array): void {
    for (let i = 0; i < block.length; i++) {
      this.buf[this.write] = block[i]
      this.write = (this.write + 1) % this.buf.length
    }
    this.filled = Math.min(this.buf.length, this.filled + block.length)
    this.totalWritten += block.length
  }

  /**
    * Delay is measured from the start of the most recently pushed output quantum.
    * Use readAt for timestamped audio.
   */
  readDelayed(output: Float32Array, delaySamples: number): boolean {
    if (delaySamples < 0 || delaySamples + output.length > this.filled) return false
    return this.readAt(output, this.totalWritten - output.length - delaySamples)
  }

  /** Read a source sample position; negative positions are the startup zero pad. */
  readAt(output: Float32Array, startSample: number): boolean {
    let complete = true
    for (let i = 0; i < output.length; i++) {
      const sample = startSample + i
      if (sample < 0) output[i] = 0
      else if (sample < this.totalWritten - this.filled || sample >= this.totalWritten) {
        output[i] = 0
        complete = false
      } else {
        const behind = this.totalWritten - sample
        output[i] = this.buf[(this.write - behind + this.buf.length) % this.buf.length]
      }
    }
    return complete
  }
}
