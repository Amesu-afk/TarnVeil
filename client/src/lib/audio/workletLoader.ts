// Общая загрузка модулей AudioWorklet через blob: URL.
//
// В dev Vite подмешивает в модуль свои импорты путём ОТ КОРНЯ сайта
// (`import "/node_modules/vite/dist/client/env.mjs"`). Из blob: такой путь не
// разрешается — «Invalid relative url or base scheme isn't hierarchical», — addModule
// падает, и воркет молча не регистрируется: приложение считает обработку включённой,
// а её нет. В собранном виде воркет самодостаточный, и замена ничего не меняет,
// поэтому правим безусловно, а не только под флагом сборки.
function absolutizeRootImports(source: string): string {
  const origin = location.origin
  const abs = (_m: string, head: string, quote: string) => `${head}${quote}${origin}/`
  return (
    source
      // import "/x", import y from "/x", export { z } from "/x".
      // Список имён ограничен [^'"], чтобы поиск `from` не перепрыгнул через кавычку
      // в СЛЕДУЮЩИЙ импорт — иначе импорт без `from` остаётся неисправленным.
      .replace(/((?:\bimport|\bexport)\s+(?:[^'"]*?\bfrom\s+)?)(["'])\/(?!\/)/g, abs)
      // Динамический import("/x").
      .replace(/(\bimport\s*\(\s*)(["'])\/(?!\/)/g, abs)
  )
}

// Один blob на модуль: addModule на тот же контекст дважды безопасен, но лишний
// сетевой заход и лишний объект в памяти не нужны.
const blobUrls = new Map<string, Promise<string>>()

// prefix подкладывается ПЕРЕД кодом модуля. Нужен он был RNNoise: emscripten-склейке
// требовались заглушки self/location до самой первой строки. RNNoise убран вместе с
// каскадом, и сейчас prefix не передаёт ни один вызывающий — параметр держится ради
// следующей wasm-модели с тем же требованием.
export function workletBlobUrl(moduleUrl: string, prefix = ''): Promise<string> {
  let pending = blobUrls.get(moduleUrl)
  if (!pending) {
    pending = (async () => {
      const source = absolutizeRootImports(await (await fetch(moduleUrl)).text())
      return URL.createObjectURL(new Blob([prefix, source], { type: 'application/javascript' }))
    })()
    blobUrls.set(moduleUrl, pending)
    // Упавший fetch не должен отравлять кэш на весь жизненный цикл страницы:
    // иначе один транзиентный сбой сети навсегда хоронит узел и все повторные
    // попытки восстановления получают тот же rejected промис.
    pending.catch(() => {
      if (blobUrls.get(moduleUrl) === pending) blobUrls.delete(moduleUrl)
    })
  }
  return pending
}

// Ждём от процессора подтверждения, что он действительно поднялся. Без этого узел мог
// бы тихо работать «в обход», а UI показывал бы обработку включённой.
export function waitForWorkletReady(node: AudioWorkletNode, timeoutMs: number): Promise<boolean> {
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
    timer = setTimeout(() => finish(false), timeoutMs)
    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string }
      if (data?.type === 'ready') finish(true)
      else if (data?.type === 'error') finish(false)
    }
  })
}
