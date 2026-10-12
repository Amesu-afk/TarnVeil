// Комфортный шум — еле слышный фон, который подмешивается в отправляемую дорожку.
//
// Зачем: нейросетевой шумодав вычищает паузы буквально в ноль. Замер на стенде —
// Нейросетевой шумодав гасит фон на 45–70 дБ, то есть между фразами в канале
// абсолютная тишина.
// Человек на другом конце слышит это не как «чисто», а как «связь пропала»: нет ни
// дыхания, ни комнатного тона, ни намёка, что собеседник ещё здесь. Про то же
// написано в deepFilterNet.ts, где предел подавления намеренно оставлен на 50 дБ.
//
// Поэтому в паузы возвращается капля собственного шума — так делают и коммерческие
// шумодавы. Уровень выбран заведомо ниже порога, на котором его можно опознать как
// шум: он не слышен отдельно, но убирает ощущение оборванной линии.

// Уровень мерен, а не назначен: множитель умножается на буфер, чей собственный rms
// −8.5 dBFS (фильтр и множитель 3.2 в fillPinkish друг друга почти гасят), так что
// итог считается от него.
//
// −62 дБFS оказалось различимо как белый шум, особенно в режиме «Сильное». Затем
// −68 — тише, но владелец всё равно слышал шум отдельно. Теперь −74: это уже на
// границе слышимого даже в наушниках в тихой комнате, и дальше опускать смысла нет —
// шум перестанет делать то, ради чего он есть, и паузы снова станут цифровыми.
const COMFORT_NOISE_GAIN = 0.00055
// Add a floor only when the output is practically silent. This activity
// threshold is below the added floor (~-74 dBFS), so very quiet speech also
// closes it. It is not a speaking detector: residual room sound can close it.
const SIGNAL_RMS = 0.00005 // -86 dBFS, about a quarter of the comfort floor RMS.
const SPEECH_HOLD_MS = 220
// Секунды закольцованного буфера. Короткая петля выдаёт себя периодичностью,
// секунды достаточно, чтобы ухо её не поймало.
const LOOP_SECONDS = 1

export interface ComfortNoise {
  source: AudioBufferSourceNode
  gain: GainNode
  update(level: number, now: number): void
  stop(): void
}

export interface ComfortNoiseGateState {
  speechUntil: number
  audible: boolean
}

export function createComfortNoiseGateState(now = 0): ComfortNoiseGateState {
  return { speechUntil: now + SPEECH_HOLD_MS, audible: false }
}

export function updateComfortNoiseGate(
  state: ComfortNoiseGateState,
  level: number,
  now: number,
): boolean {
  if (level >= SIGNAL_RMS) state.speechUntil = now + SPEECH_HOLD_MS
  state.audible = now >= state.speechUntil
  return state.audible
}

// Розоватый шум: белый, заваленный сверху простым однополюсным фильтром. Ровный
// белый на слух «шипит», а мягкий низкочастотный ближе к тому, как звучит комната.
function fillPinkish(data: Float32Array): void {
  let last = 0
  for (let i = 0; i < data.length; i++) {
    const white = Math.random() * 2 - 1
    last = 0.92 * last + 0.08 * white
    data[i] = last * 3.2
  }
}

// Узел подмешивается в САМОМ конце цепочки — после анализатора, прямо перед
// отправкой. Иначе комфортный шум попал бы в индикатор уровня и обводку говорящего
// (собеседник вечно «говорит»), а ручное усиление микрофона поднимало бы его вместе
// с голосом.
export function createComfortNoise(ctx: BaseAudioContext, destination: AudioNode): ComfortNoise | null {
  try {
    const frames = Math.floor(ctx.sampleRate * LOOP_SECONDS)
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate)
    fillPinkish(buffer.getChannelData(0))

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true

    const gain = ctx.createGain()
    gain.gain.value = 0
    const state = createComfortNoiseGateState(
      typeof performance === 'undefined' ? 0 : performance.now(),
    )

    source.connect(gain)
    gain.connect(destination)
    source.start()

    return {
      source,
      gain,
      update(level, now) {
        const target = updateComfortNoiseGate(state, level, now) ? COMFORT_NOISE_GAIN : 0
        try {
          // Голос закрывает шум почти мгновенно; в паузу «комната» возвращается
          // плавнее, чтобы граница не читалась отдельным щелчком.
          gain.gain.setTargetAtTime(target, ctx.currentTime, target === 0 ? 0.01 : 0.08)
        } catch {
          gain.gain.value = target
        }
      },
      stop() {
        try {
          source.stop()
        } catch {
          /* уже остановлен */
        }
        source.disconnect()
        gain.disconnect()
      },
    }
  } catch {
    // Без комфортного шума звук просто останется «сухим» — это не повод срывать звонок.
    return null
  }
}
