import type { DeepFilterNet3Core } from './vendor/deepfilternet3'
import { appOrigin } from './api'

// Подключение DeepFilterNet 3 к графу микрофона — сильный режим шумоподавления.
// В отличие от RNNoise (см. noiseSuppressor.ts) это не полосовые множители, а комплексная
// фильтрация по бинам, поэтому он вытягивает нестационарный шум: щелчки, стук, фон улицы.
// Плата — 24 МБ ассетов и задержка ~31 мс против ~10 у RNNoise (замерено на стенде).
//
// Узел встаёт в тот же разрыв: source → [шумодав] → gain → analyser → destination.

const REQUIRED_SAMPLE_RATE = 48000

// Предел ослабления шума в дБ. Замер на стенде: значение соблюдается точно (20 → ровно
// −20 дБ, 50 → ровно −50 дБ). 0 — байпас. 100 вырезает в НОЛЬ всё неречевое вместе с
// комнатным тоном, и пауза звучит как обрыв связи, поэтому берём 50: сильно, но воздух
// в паузах остаётся.
const SUPPRESSION_DB = 50

// Ассеты (wasm ~16 МБ + модель ~8 МБ) раздаём со СВОЕГО origin. У вендорного файла по
// умолчанию прошит чужой cdn.mezon.ai: это и утечка факта звонка наружу, и молчаливая
// поломка шумодава в день, когда чужой CDN сменит пути. Раздачу поднимает сервер
// (см. префикс /dfn3/ в server/src/app.ts), файлы лежат вне git.
function assetBase(): string {
  return `${appOrigin()}/dfn3`
}

// Одно ядро на приложение: держит скомпилированный wasm и байты модели. Качать 24 МБ
// повторно не за что — микрофон перезапускается часто.
let corePromise: Promise<DeepFilterNet3Core | null> | null = null

async function getCore(): Promise<DeepFilterNet3Core | null> {
  if (!corePromise) {
    corePromise = (async () => {
      try {
        // Грузим вендорный файл лениво: внутри него ~18 КБ кода воркета, и висеть в
        // общем чанке звонка ради тех, кто этот режим не включал, ему незачем.
        const { DeepFilterNet3Core } = await import('./vendor/deepfilternet3')
        const core = new DeepFilterNet3Core({
          sampleRate: REQUIRED_SAMPLE_RATE,
          noiseReductionLevel: SUPPRESSION_DB,
          assetConfig: { cdnUrl: assetBase() },
        })
        // Здесь качаются ассеты и компилируется wasm — самая рискованная часть, и она
        // честно бросает: нет сети, не залиты файлы, нет SIMD в браузере.
        await core.initialize()
        return core
      } catch {
        return null
      }
    })()
  }
  const core = await corePromise
  // Неудачу не запоминаем: сеть могла моргнуть, следующее включение микрофона повторит.
  if (!core) corePromise = null
  return core
}

// Узел кэшируем на контекст — иначе течёт память. createAudioWorkletNode внутри
// вендорного файла каждый раз делает addModule с новым blob-URL: это новый экземпляр
// wasm в области воркета плюс новый df_create с моделью (~8 МБ). Освободить это нечем —
// df_destroy наружу не экспортирован, а FinalizationRegistry там создан, но в него
// ничего не регистрируют. Микрофон же пересоздаётся при каждой смене устройства,
// усиления и настроек, так что без кэша память росла бы монотонно.
// (Повторный вызов при этом НЕ падает — проверено в Chrome, дело именно в памяти.)
// Переподключать один и тот же узел безопасно: с отключённым входом его process()
// просто ничего не делает.
const nodes = new WeakMap<BaseAudioContext, AudioWorkletNode>()

export function deepFilterSupported(ctx: BaseAudioContext): boolean {
  return typeof AudioWorkletNode !== 'undefined' && !!ctx.audioWorklet && ctx.sampleRate === REQUIRED_SAMPLE_RATE
}

// null — среда не тянет или ассеты недоступны. Вызывающий строит граф без шумодава и
// показывает это в настройках честно.
//
// ОГОВОРКА: в отличие от RNNoise мы НЕ ждём подтверждения из воркета — вендорный
// процессор при внутренней ошибке молча уходит в проброс, не сообщая наружу. Окно для
// такой тихой неудачи узкое: всё тяжёлое (загрузка + WebAssembly.compile) происходит
// в главном потоке выше и бросает по-настоящему.
export async function createDeepFilterNode(ctx: BaseAudioContext): Promise<AudioWorkletNode | null> {
  if (!deepFilterSupported(ctx)) return null
  const cached = nodes.get(ctx)
  if (cached) return cached
  const core = await getCore()
  if (!core) return null
  try {
    const node = await core.createAudioWorkletNode(ctx)
    nodes.set(ctx, node)
    return node
  } catch {
    return null
  }
}
