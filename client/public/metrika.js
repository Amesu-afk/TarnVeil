// Яндекс.Метрика для статических публичных страниц TarnVeil.
// Внутри SPA счётчиком управляет src/lib/metrics.ts: после входа он отключается,
// чтобы личные сообщения, звонки и настройки не попадали в аналитику.
(() => {
  'use strict'

  const COUNTER_ID = 110766970
  const TAG_URL = `https://mc.yandex.ru/metrika/tag.js?id=${COUNTER_ID}`
  const host = window.location.hostname
  if (host !== 'tarnveil.ru' && host !== 'www.tarnveil.ru') return

  if (!window.ym) {
    const queue = function (...args) {
      ;(queue.a = queue.a || []).push(args)
    }
    queue.l = Date.now()
    window.ym = queue
  }

  if (!document.querySelector(`script[src="${TAG_URL}"]`)) {
    const script = document.createElement('script')
    script.async = true
    script.src = TAG_URL
    script.dataset.metrika = 'tarnveil-static'
    document.head.appendChild(script)
  }

  window.ym(COUNTER_ID, 'init', {
    ssr: true,
    webvisor: true,
    clickmap: true,
    ecommerce: 'dataLayer',
    referrer: document.referrer,
    url: window.location.href,
    accurateTrackBounce: true,
    trackLinks: true,
  })

  // Те же цели, что шлют кнопки скачивания на экране входа (Login.tsx), — иначе
  // скачивания со статических страниц видны только автоцелью «скачивание файла»,
  // без разбивки на Windows и Android.
  const DOWNLOAD_GOALS = [
    [/\.exe$/i, 'windows_download'],
    [/\.apk$/i, 'android_download'],
  ]
  const onDownloadClick = (event) => {
    if (event.type === 'auxclick' && event.button !== 1) return
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link) return
    const url = new URL(link.href, window.location.href)
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/download/')) return
    const match = DOWNLOAD_GOALS.find(([pattern]) => pattern.test(url.pathname))
    if (match) window.ym(COUNTER_ID, 'reachGoal', match[1])
  }
  document.addEventListener('click', onDownloadClick, true)
  document.addEventListener('auxclick', onDownloadClick, true)
})()
