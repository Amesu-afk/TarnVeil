// Комфортный шум — еле слышный фон, который подмешивается в отправляемую дорожку.
//
// Зачем: нейросетевой шумодав вычищает паузы буквально в ноль. Замер на стенде —
// Нейросетевой шумодав гасит фон на 45–70 дБ, то есть между фразами в канале
// абсолютная тишина.
// Человек на другом конце слышит это не как «чисто», а как «связь пропала»: нет ни
// дыхания, ни комнатного тона, ни намёка, что собеседник ещё здесь. Про то же
// написано в deepFilterNet.ts, где предел подавления намеренно оставлен на 50 дБ.
//
// Поэтому в паузы возвращается небольшой собственный фон. Он идёт отдельной
// веткой и не меняет амплитуду сигнала микрофона.

// Уровень мерен, а не назначен: множитель умножается на буфер, чей собственный rms
// −8.5 dBFS (фильтр и множитель 3.2 в fillPinkish друг друга почти гасят), так что
// итог считается от него.
//
// Balanced сохраняет прежний уровень около−74дБFS. В SmartNet применяем
// прослушанный исследовательский профиль ещё на12дБ ниже, около−86дБFS.
const COMFORT_NOISE_GAIN = 0.00055
// SmartNet listening trials used a 12dB lower additive floor. The microphone
// signal has a separate connection; this changes only the generated room tone.
export type ComfortNoiseProfile = 'balanced' | 'smartnet'
const SMARTNET_COMFORT_FACTOR = 10 ** (-12 / 20)
// Add a floor only when the output is practically silent. This activity
// threshold stays unchanged for both floor profiles, so lowering the generated
// noise never changes which microphone samples close it. It is not a speaking
// detector: quiet speech or residual room sound can close it.
const SIGNAL_RMS = 0.00005 // -86 dBFS; measured before the added floor.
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
export function createComfortNoise(
  ctx: BaseAudioContext,
  destination: AudioNode,
  profile: ComfortNoiseProfile = 'balanced',
): ComfortNoise | null {
  try {
    const floor = COMFORT_NOISE_GAIN * (profile === 'smartnet' ? SMARTNET_COMFORT_FACTOR : 1)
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
        const target = updateComfortNoiseGate(state, level, now) ? floor : 0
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
