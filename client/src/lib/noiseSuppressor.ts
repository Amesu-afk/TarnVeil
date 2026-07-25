import workletUrl from './rnnoiseWorklet.ts?worker&url'

// Подключение нейросетевого шумодава (RNNoise) к графу микрофона. Сам расчёт живёт
// в AudioWorklet (см. rnnoiseWorklet.ts) — в аудиопотоке, чтобы не зависеть от загрузки
// основного потока: там любая просадка означает щелчки в голосе.
//
// Узел ставится в разрыв source → [шумодав] → gain → analyser → destination.

export const NOISE_SUPPRESSOR_NODE = 'tarnveil-noise-suppressor'
const REQUIRED_SAMPLE_RATE = 48000

// addModule на один и тот же контекст дважды безопасен, но лишний сетевой заход не нужен.
const registered = new WeakSet<BaseAudioContext>()

// В AudioWorkletGlobalScope нет ни self, ни location — а emscripten-склейка RNNoise
// трогает `self.location.href` первой же строкой и падает с ReferenceError. Внешне это
// выглядит как «модуль загрузился, но процессор не зарегистрирован», поэтому подкладываем
// заглушки ПЕРЕД кодом модуля. Пустой href безопасен: wasm вшит в сам файл (SINGLE_FILE),
// догружать по относительному пути нечего.
const WORKLET_SHIM = [
  'globalThis.self = globalThis;',
  'if (!globalThis.location) globalThis.location = { href: "" };',
  '',
].join('\n')

let blobUrlPromise: Promise<string> | null = null

async function workletBlobUrl(): Promise<string> {
  if (!blobUrlPromise) {
    blobUrlPromise = (async () => {
      const source = await (await fetch(workletUrl)).text()
      return URL.createObjectURL(new Blob([WORKLET_SHIM, source], { type: 'application/javascript' }))
    })()
  }
  return blobUrlPromise
}

export function noiseSuppressorSupported(ctx: BaseAudioContext): boolean {
  return typeof AudioWorkletNode !== 'undefined' && !!ctx.audioWorklet && ctx.sampleRate === REQUIRED_SAMPLE_RATE
}

// null — среда не тянет (нет AudioWorklet, не та частота, wasm не поднялся). Вызывающий
// в этом случае строит граф без шумодава: лучше звук с шумом, чем без звука.
export async function createNoiseSuppressorNode(ctx: BaseAudioContext): Promise<AudioWorkletNode | null> {
  if (!noiseSuppressorSupported(ctx)) return null
  try {
    if (!registered.has(ctx)) {
      await ctx.audioWorklet.addModule(await workletBlobUrl())
      registered.add(ctx)
    }
    const node = new AudioWorkletNode(ctx, NOISE_SUPPRESSOR_NODE, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { enabled: true },
    })
    // Ждём подтверждения, что wasm внутри воркета действительно поднялся: иначе узел
    // тихо работал бы «в обход», и мы бы считали шумодав включённым.
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 5000)
      node.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: string }
        if (data?.type === 'ready') {
          clearTimeout(timer)
          resolve(true)
        } else if (data?.type === 'error') {
          clearTimeout(timer)
          resolve(false)
        }
      }
    })
    if (!ready) {
      node.disconnect()
      return null
    }
    return node
  } catch {
    return null
  }
}
