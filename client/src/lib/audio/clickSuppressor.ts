import workletUrl from './clickSuppressorWorklet.ts?worker&url'
import { CLICK_SUPPRESSOR_NODE, type ClickSuppressionStrength } from './clickSuppression'
import { waitForWorkletReady, workletBlobUrl } from './workletLoader'

// Подключение подавителя щелчков к графу микрофона. Расчёт живёт в AudioWorklet — в
// аудиопотоке, чтобы не зависеть от загрузки основного: там любая просадка означает
// щелчки в голосе, а мы их как раз и убираем.
//
// Узел встаёт сразу ПОСЛЕ шумодава: тому проще работать по сырому сигналу (он на нём
// обучен), а щелчок ищется легче на уже вычищенном фоне.

const registered = new WeakSet<BaseAudioContext>()
const READY_TIMEOUT_MS = 5_000

// Реальные события ввода дают точное время потенциального механического щелчка и не
// требуют угадывать его по голосу. В worklet уходит только тип `input-noise`: ни код
// клавиши, ни координаты, ни введённый текст не читаются и не сохраняются.
export function installInputNoiseHints(node: AudioWorkletNode): () => void {
  if (typeof window === 'undefined') return () => {}
  const hint = (event: Event) => {
    if (!event.isTrusted) return
    if (event instanceof KeyboardEvent && event.repeat) return
    node.port.postMessage({
      type: 'input-noise',
      source: event instanceof KeyboardEvent ? 'keyboard' : 'pointer',
    })
  }
  const events = ['pointerdown', 'pointerup', 'keydown', 'keyup'] as const
  for (const name of events) window.addEventListener(name, hint, { capture: true, passive: true })
  return () => {
    for (const name of events) window.removeEventListener(name, hint, { capture: true })
  }
}

// null — среда не тянет AudioWorklet. Вызывающий строит граф без подавителя: лучше
// звук со щелчками, чем без звука.
export async function createClickSuppressorNode(
  ctx: BaseAudioContext,
  strength: ClickSuppressionStrength = 'balanced',
): Promise<AudioWorkletNode | null> {
  if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) return null
  try {
    if (!registered.has(ctx)) {
      await ctx.audioWorklet.addModule(await workletBlobUrl(workletUrl))
      registered.add(ctx)
    }
    const node = new AudioWorkletNode(ctx, CLICK_SUPPRESSOR_NODE, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { enabled: true, strength },
    })
    if (!await waitForWorkletReady(node, READY_TIMEOUT_MS)) {
      node.disconnect()
      return null
    }
    return node
  } catch {
    return null
  }
}
