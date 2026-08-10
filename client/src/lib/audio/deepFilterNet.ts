import type { DeepFilterNet3Core } from './vendor/deepfilternet3'
import { appOrigin } from '../net/api'

// Подключение DeepFilterNet 3 к графу микрофона — сильный режим шумоподавления.
// В отличие от GTCRN («Умное», см. gtcrn.ts) модель работает на полных 48 кГц: не маска
// фильтрация по бинам, поэтому он вытягивает нестационарный шум: щелчки, стук, фон улицы.
// Плата — 24 МБ ассетов и задержка около 40 мс: небольшой
// дополнительный буфер нужен, чтобы кадры модели 480 не рвали рендер-блоки по 128.
//
// Узел встаёт в тот же разрыв: source → [шумодав] → gain → analyser → destination.

const REQUIRED_SAMPLE_RATE = 48000

// Предел ослабления шума в дБ. Замер на стенде: значение соблюдается точно (20 → ровно
// −20 дБ, 50 → ровно −50 дБ). 0 — байпас, 100 вырезает в НОЛЬ всё неречевое.
//
// Было 80, но живая проверка показала, что под речью остаются белый фон и удары клавиш.
// «Сильное» выбирают именно ради максимальной чистоты, поэтому поднимаем предел до 95:
// это ещё оставляет небольшой запас до жёсткого нуля на 100, но остаток неречевого
// сигнала становится примерно в 5,6 раза тише по амплитуде.
const SUPPRESSION_DB = 95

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
const INITIALIZATION_TIMEOUT_MS = 15_000

// Вендорный AssetLoader не принимает AbortSignal, поэтому физически отменить уже
// начатый fetch нельзя. Но ограничиваем ожидание, которое блокирует запуск
// микрофона: по истечении дедлайна транспорт честно перейдёт на browser fallback,
// а поздний результат будет проигнорирован и следующий выбор режима попробует ещё раз.
function initializeWithinTimeout(core: DeepFilterNet3Core): Promise<DeepFilterNet3Core | null> {
  return new Promise((resolve) => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    const finish = (result: DeepFilterNet3Core | null) => {
      if (settled) return
      settled = true
      if (timeout !== null) clearTimeout(timeout)
      resolve(result)
    }

    timeout = setTimeout(() => finish(null), INITIALIZATION_TIMEOUT_MS)
    void core.initialize().then(
      () => finish(core),
      () => finish(null)
    )
  })
}

async function getCore(): Promise<DeepFilterNet3Core | null> {
  let pending = corePromise
  if (!pending) {
    pending = (async () => {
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
        return await initializeWithinTimeout(core)
      } catch {
        return null
      }
    })()
    corePromise = pending
  }
  const core = await pending
  // Неудачу не запоминаем: сеть могла моргнуть, следующее включение микрофона повторит.
  if (!core && corePromise === pending) corePromise = null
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
const WORKLET_READY_TIMEOUT_MS = 5_000

export function deepFilterSupported(ctx: BaseAudioContext): boolean {
  return typeof AudioWorkletNode !== 'undefined' && !!ctx.audioWorklet && ctx.sampleRate === REQUIRED_SAMPLE_RATE
}

function waitForWorkletReady(node: AudioWorkletNode): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (ready: boolean) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      node.port.onmessage = null
      resolve(ready)
    }
    timer = setTimeout(() => finish(false), WORKLET_READY_TIMEOUT_MS)
    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string }
      if (data?.type === 'ready') finish(true)
      else if (data?.type === 'error') finish(false)
    }
  })
}

// null — среда не тянет или ассеты недоступны. Вызывающий строит граф без шумодава и
// показывает это в настройках честно.
export async function createDeepFilterNode(ctx: BaseAudioContext): Promise<AudioWorkletNode | null> {
  if (!deepFilterSupported(ctx)) return null
  const cached = nodes.get(ctx)
  if (cached) return cached
  const core = await getCore()
  if (!core) return null
  try {
    const node = await core.createAudioWorkletNode(ctx)
    if (!await waitForWorkletReady(node)) {
      node.disconnect()
      return null
    }
    nodes.set(ctx, node)
    return node
  } catch {
    return null
  }
}
