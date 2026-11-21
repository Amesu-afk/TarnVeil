// Яндекс.Метрика для статических публичных страниц TarnVeil.
// Внутри SPA счётчиком управляет src/lib/metrics.ts: после входа он отключается,
// чтобы личные сообщения, звонки и настройки не попадали в аналитику.
(() => {
  'use strict'

  const COUNTER_ID = 110766970
  const TAG_URL = `https://mc.yandex.ru/metrika/tag.js?id=${COUNTER_ID}`
  const host = window.location.hostname
  if (host !== 'tarnveil.ru' && host !== 'www.tarnveil.ru') return
  const query = new URLSearchParams(window.location.search)
  // Explicitly exclude QA sessions and preserve the choice on internal links.
  const analyticsOff = query.get('analytics') === 'off'
  for (const link of document.querySelectorAll('a[href]')) {
    const url = new URL(link.href, location.href)
    if (analyticsOff && url.origin === location.origin) {
      url.searchParams.set('analytics', 'off')
      link.href = url.href
    }
  }
  const publicGoals = new Set(['windows_download', 'android_download', 'demo_opened', 'demo_played', 'demo_compared', 'audio_check_started', 'audio_check_succeeded', 'demo_to_app', 'app_opened', 'manifest_viewed', 'manifest_to_open'])
  window.tarnveilGoal = goal => {
    if (!analyticsOff && publicGoals.has(goal) && typeof window.ym === 'function') window.ym(COUNTER_ID, 'reachGoal', goal)
  }
  if (analyticsOff) return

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
    // A chosen file is local-only. Do not record its picker or result UI.
    webvisor: window.location.pathname !== '/check-audio.html',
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
  document.addEventListener('click', event => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link) return
    const url = new URL(link.href, location.href)
    if (url.origin !== location.origin) return
    const goal = link.dataset.goal || (
      /\/(keyboard-noise-demo|en\/remove-keyboard-noise)\.html$/.test(url.pathname) ? 'demo_opened' :
      url.pathname === '/' && link.matches('.button, .open') ? 'app_opened' : null
    )
    if (goal) window.tarnveilGoal(goal)
  }, true)
})()
