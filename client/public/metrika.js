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
})()
