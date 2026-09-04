import { describe, expect, it } from 'vitest'
import {
  SpeakingFloor,
  speakingWithHold,
  SPEAKING_FLOOR_MIN,
  SPEAKING_HOLD_MS,
  SPEAKING_RMS,
} from './audioTuning'

// Обводка «говорит» при НЕПРЕРЫВНОЙ речи не должна мигать. Замерено на настоящей речи
// (окно анализатора 42 мс, опрос 25 мс): с фиксированным порогом при обычном уровне
// разговора −21 дБFS обводка горит 98 % времени, а у тихого микрофона на −33 дБFS уже
// 80 %, на −36 дБFS 39 %. Здесь та же арифметика на синтетическом следе.

const POLL_MS = 25

/** След RMS «непрерывная речь»: слоги с провалами между ними, как в живом голосе.
 *
 * Глубина провала взята по замеру настоящей речи: при медиане 0.09 пятая часть окон
 * анализатора оказывается ниже 0.035, то есть между слогами уровень падает больше чем
 * на 20 дБ. Мелкий провал (впятеро) — нереалистично, и порог от фона на нём садится
 * прямо на речь.
 */
function speechTrace(rms: number, samples = 800): number[] {
  const out: number[] = []
  for (let index = 0; index < samples; index++) {
    const phase = (index * POLL_MS) % 200
    const syllable = phase < 140 ? 1 : 0.08
    // Плюс дрожание, чтобы след не был идеально периодическим.
    const jitter = 0.85 + 0.3 * Math.abs(Math.sin(index * 1.7))
    out.push(rms * syllable * jitter)
  }
  return out
}

/** Доля времени, когда обводка горит, для заданного порога.
 *
 * `skipMs` пропускает разогрев: оценка фона стартует с первого замера, а он вполне
 * может прийтись на пик речи, и несколько секунд она сходится вниз. Установившийся
 * режим и разогрев проверяются отдельно — жалоба была про разговор, а не про первые
 * две секунды после входа в комнату.
 */
function litShare(
  trace: number[],
  threshold: (level: number, now: number) => number,
  skipMs = 0,
): number {
  const activeUntil = new Map<string, number>()
  let lit = 0
  let counted = 0
  trace.forEach((level, index) => {
    const now = index * POLL_MS
    const detected = new Set<string>()
    if (level > threshold(level, now)) detected.add('alice')
    const speaking = speakingWithHold(detected, activeUntil, now, SPEAKING_HOLD_MS).has('alice')
    if (now < skipMs) return
    counted++
    if (speaking) lit++
  })
  return lit / counted
}

const fixed = () => SPEAKING_RMS

describe('порог обводки «говорит»', () => {
  it('на обычном уровне разговора фиксированного порога хватало и раньше', () => {
    expect(litShare(speechTrace(0.09), fixed)).toBeGreaterThan(0.95)
  })

  it('ВОСПРОИЗВОДИТ поломку: у тихого микрофона фиксированный порог мигает', () => {
    // Это исходная жалоба: «говорю без остановки, а индикация прыгает».
    expect(litShare(speechTrace(0.03), fixed)).toBeLessThan(0.85)
  })

  it('подстроенный под фон порог держит обводку ровно на любом уровне', () => {
    for (const rms of [0.09, 0.05, 0.03, 0.02, 0.012]) {
      const floor = new SpeakingFloor()
      const share = litShare(speechTrace(rms, 1600), (level, now) => floor.update(level, now), 8000)
      expect(share, `уровень ${rms}`).toBeGreaterThan(0.95)
    }
  })

  it('и во время разогрева он не хуже фиксированного', () => {
    // Порог ограничен сверху нынешним, поэтому пока оценка фона сходится, поведение
    // ровно такое же, как сегодня, — а дальше только лучше. Ни одной секунды хуже.
    for (const rms of [0.09, 0.03, 0.02]) {
      const floor = new SpeakingFloor()
      const adaptive = litShare(speechTrace(rms), (level, now) => floor.update(level, now))
      expect(adaptive, `уровень ${rms}`).toBeGreaterThanOrEqual(litShare(speechTrace(rms), fixed))
    }
  })

  it('порог умеет только опускаться, но не подниматься выше нынешнего', () => {
    // Ключевая страховка. Без неё в шумной комнате фон поднял бы порог ВЫШЕ речи, и
    // обводка сломалась бы там, где сегодня работает (замерено: речь −21 дБFS при
    // шуме −30 дБFS — 97 % → 56 %).
    const floor = new SpeakingFloor()
    let now = 0
    for (let index = 0; index < 4000; index++) floor.update(0.05, (now += POLL_MS))
    expect(floor.current()).toBeLessThanOrEqual(SPEAKING_RMS)
  })

  it('не опускается ниже разумного минимума — иначе загорится от тишины', () => {
    const floor = new SpeakingFloor()
    let now = 0
    for (let index = 0; index < 4000; index++) floor.update(0, (now += POLL_MS))
    expect(floor.current()).toBe(SPEAKING_FLOOR_MIN)
    expect(floor.update(SPEAKING_FLOOR_MIN * 0.5, now + POLL_MS)).toBe(SPEAKING_FLOOR_MIN)
  })

  it('фон после цифровой тишины нейрошумодава обводку не зажигает', () => {
    // Жалоба 2026-08-21: с «Умным» обводка горела постоянно. Нейрошумодав —
    // единственное, что отдаёт настоящий цифровой ноль, и оценка фона обваливается
    // в него за 700 мс. Когда модель перестаёт давить в ноль, возвращается обычный
    // фон тихой комнаты (замерено в живом графе: 0.0056) — и он не должен считаться
    // речью только потому, что перед ним была абсолютная тишина. Вверх оценка ползёт
    // 42 с, поэтому спасает здесь именно нижняя граница порога.
    const floor = new SpeakingFloor()
    const trace = Array.from({ length: 2400 }, (_, index) => (index * POLL_MS < 10_000 ? 0 : 0.0056))
    expect(litShare(trace, (level, now) => floor.update(level, now))).toBe(0)
  })

  it('ровный фон обводку не зажигает', () => {
    // Розовый шум вентилятора: уровень держится, речи нет — гореть нечему.
    const floor = new SpeakingFloor()
    const steady = Array.from({ length: 800 }, (_, index) => 0.02 * (0.95 + 0.1 * Math.sin(index)))
    expect(litShare(steady, (level, now) => floor.update(level, now))).toBeLessThan(0.05)
  })

  it('фон едет за въехавшим гулом, а речь его не поднимает', () => {
    const floor = new SpeakingFloor()
    let now = 0
    // Тишина: порог падает до минимума.
    for (let index = 0; index < 400; index++) floor.update(0.001, (now += POLL_MS))
    const quiet = floor.current()
    // Десять секунд речи подряд: порог не должен уползти вверх настолько,
    // чтобы перестать её замечать.
    for (const level of speechTrace(0.03, 400)) floor.update(level, (now += POLL_MS))
    expect(floor.current()).toBeLessThan(0.03)
    expect(floor.current()).toBeGreaterThanOrEqual(quiet)
  })
})
