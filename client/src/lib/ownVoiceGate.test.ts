import { describe, expect, it } from 'vitest'
import {
  createOwnVoiceGateState,
  spectralBrightness,
  updateOwnVoiceGate,
  type OwnVoiceGateState,
} from './ownVoiceGate'

const FRAME_MS = 25
// Яркость «своего» голоса у микрофона; дальний голос в комнате глуше.
const NEAR_BRIGHTNESS = 0.42
const FAR_BRIGHTNESS = 0.18

// Прогон N кадров одного уровня. Возвращает состояние гейта на последнем кадре.
function feed(
  state: OwnVoiceGateState,
  level: number,
  frames: number,
  start: number,
  brightness = NEAR_BRIGHTNESS,
): { open: boolean; now: number } {
  let now = start
  let open = false
  for (let i = 0; i < frames; i++) {
    now += FRAME_MS
    open = updateOwnVoiceGate(state, { level, brightness }, now)
  }
  return { open, now }
}

describe('гейт «только мой голос»', () => {
  it('пропускает первую фразу, пока о голосе ничего не известно', () => {
    const state = createOwnVoiceGateState()
    // Ни одного кадра до этого — профиля нет, и гейт обязан быть открыт: съеденное
    // первое слово хуже, чем пропущенный фон.
    expect(updateOwnVoiceGate(state, { level: 0.05, brightness: NEAR_BRIGHTNESS }, FRAME_MS)).toBe(true)
  })

  it('закрывается на фоне после того, как услышал свой голос', () => {
    const state = createOwnVoiceGateState()
    // Две секунды собственной речи: профиль набирается сам, без записи образца.
    const speech = feed(state, 0.2, 80, 0)
    expect(speech.open).toBe(true)
    // Разговор в комнате в паузе — на 20+ дБ тише собственного голоса.
    const background = feed(state, 0.015, 80, speech.now, FAR_BRIGHTNESS)
    expect(background.open).toBe(false)
  })

  it('не режет собственную тихую фразу после громкой', () => {
    const state = createOwnVoiceGateState()
    const loud = feed(state, 0.25, 80, 0)
    const quiet = feed(state, 0.06, 20, loud.now)
    expect(quiet.open).toBe(true)
  })

  it('держит хвост между слогами', () => {
    const state = createOwnVoiceGateState()
    const speech = feed(state, 0.2, 80, 0)
    // Короткий провал между слогами (100 мс) короче хвоста в 300 мс.
    const gap = feed(state, 0.002, 4, speech.now)
    expect(gap.open).toBe(true)
    // Пауза подлиннее — гейт закрывается.
    const pause = feed(state, 0.002, 20, gap.now)
    expect(pause.open).toBe(false)
  })

  it('отвергает громкий, но глухой голос из комнаты', () => {
    const state = createOwnVoiceGateState()
    // Секунда своей речи — набирается и уровень, и яркость.
    const speech = feed(state, 0.3, 80, 0)
    const pause = feed(state, 0.002, 20, speech.now)
    expect(pause.open).toBe(false)
    // Сосед в полутора метрах: по уровню прошёл бы порог, но спектр заметно глуше.
    const neighbour = feed(state, 0.08, 40, pause.now, FAR_BRIGHTNESS)
    expect(neighbour.open).toBe(false)
    // Свой голос той же громкости проходит — значит, отвергается тембр, а не громкость.
    const mine = feed(state, 0.08, 8, neighbour.now, NEAR_BRIGHTNESS)
    expect(mine.open).toBe(true)
  })

  // Из живой проверки: печатать и говорить одновременно. Удар по клавише рядом с
  // микрофоном в разы громче речи, и если он задерёт «свой максимум», порог уедет
  // вверх и гейт начнёт глушить собственный голос.
  it('не задирает порог от удара по клавише', () => {
    const state = createOwnVoiceGateState()
    const speech = feed(state, 0.15, 80, 0)
    const peakAfterSpeech = state.peak
    // Щелчок: один-два кадра уровня 0.8 посреди речи.
    const click = feed(state, 0.8, 2, speech.now)
    expect(state.peak).toBeLessThan(peakAfterSpeech * 1.2)
    // И сразу после щелчка обычная речь той же громкости обязана проходить.
    const after = feed(state, 0.15, 8, click.now)
    expect(after.open).toBe(true)
  })

  it('подстраивается, если пересесть дальше от микрофона', () => {
    const state = createOwnVoiceGateState()
    feed(state, 0.4, 80, 0)
    // Полминуты тишины: максимум затухает, иначе после переезда за другой стол гейт
    // считал бы новую (более тихую) речь фоном.
    const silence = feed(state, 0.001, 1200, 80 * FRAME_MS)
    const afterMove = feed(state, 0.05, 12, silence.now)
    expect(afterMove.open).toBe(true)
  })
})

describe('яркость спектра', () => {
  const binHz = 48000 / 512

  it('растёт с долей верхних частот', () => {
    const bins = new Uint8Array(256)
    const dull = new Uint8Array(256)
    for (let i = 0; i < bins.length; i++) {
      const hz = i * binHz
      bins[i] = hz >= 2000 && hz <= 6000 ? 200 : hz <= 1000 ? 200 : 0
      dull[i] = hz <= 1000 ? 200 : 0
    }
    expect(spectralBrightness(bins, binHz)).toBeGreaterThan(spectralBrightness(dull, binHz))
  })

  it('на тишине не делит на ноль', () => {
    expect(spectralBrightness(new Uint8Array(256), binHz)).toBe(0)
    expect(spectralBrightness(new Uint8Array(0), binHz)).toBe(0)
  })
})
