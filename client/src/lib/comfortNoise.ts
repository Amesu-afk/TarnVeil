// Комфортный шум — еле слышный фон, который подмешивается в отправляемую дорожку.
//
// Зачем: нейросетевой шумодав вычищает паузы буквально в ноль. Замер на стенде —
// RNNoise гасит фон на 45–70 дБ, то есть между фразами в канале абсолютная тишина.
// Человек на другом конце слышит это не как «чисто», а как «связь пропала»: нет ни
// дыхания, ни комнатного тона, ни намёка, что собеседник ещё здесь. Про то же
// написано в deepFilterNet.ts, где предел подавления намеренно оставлен на 50 дБ.
//
// Поэтому в паузы возвращается капля собственного шума — так делают и коммерческие
// шумодавы. Уровень выбран заведомо ниже порога, на котором его можно опознать как
// шум: он не слышен отдельно, но убирает ощущение оборванной линии.

// Подобрано по замеру: даёт около −62 дБFS по RMS. Тише (−69 у первой версии) —
// «воздуха» уже не слышно и эффект пропадает, заметно громче — начинает читаться
// как шипение, а не как тихая комната.
const COMFORT_NOISE_GAIN = 0.0022
// Секунды закольцованного буфера. Короткая петля выдаёт себя периодичностью,
// секунды достаточно, чтобы ухо её не поймало.
const LOOP_SECONDS = 1

export interface ComfortNoise {
  source: AudioBufferSourceNode
  gain: GainNode
  stop(): void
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
    gain.gain.value = COMFORT_NOISE_GAIN

    source.connect(gain)
    gain.connect(destination)
    source.start()

    return {
      source,
      gain,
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
