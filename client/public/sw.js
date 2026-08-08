/* TarnVeil остаётся сетевым приложением: service worker намеренно не кэширует API,
   сообщения и вложения. Он нужен для двух вещей — установки PWA и Web Push. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})

// Куда вести по клику. Сокет-события догонят сами, когда вкладка станет активной
// (сервер придерживает звонок и досылает его на возврат из фона), поэтому здесь
// достаточно открыть нужный раздел.
function targetUrl(data) {
  if (data.type === 'call') return '/#/friends'
  if (data.type === 'dm' && data.fromUserId) return `/#/messages/${data.fromUserId}`
  if (data.type === 'discussion_mention' && data.serverId && data.discussionId) {
    return `/#/communities/${data.serverId}/discussions/${data.discussionId}`
  }
  if (data.type === 'event' && data.serverId) return `/#/communities/${data.serverId}`
  return '/'
}

self.addEventListener('push', (event) => {
  let payload = {}
  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    payload = {}
  }
  const data = payload.data || {}
  const isCall = data.type === 'call'

  event.waitUntil(
    self.registration.showNotification(payload.title || 'TarnVeil', {
      body: payload.body || '',
      icon: '/favicon-192.png',
      badge: '/favicon-96.png',
      // Звонок живёт 45 секунд и не должен теряться в шторке — держим его до реакции
      // и разрешаем звук с вибрацией. Остальное поведение — обычное.
      requireInteraction: isCall,
      vibrate: isCall ? [200, 100, 200, 100, 200] : undefined,
      // Одна метка на разговор: второе сообщение от того же человека заменяет прежнее
      // уведомление, а не копится стопкой. Для звонка метка своя — он не должен
      // затирать переписку и наоборот.
      tag: isCall ? 'tarnveil-call' : `tarnveil-${data.type || 'msg'}-${data.fromUserId || data.discussionId || ''}`,
      renotify: true,
      data,
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = targetUrl(event.notification.data || {})

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      // Уже открытую вкладку поднимаем, а не плодим вторую: во второй пришлось бы заново
      // поднимать сокет и расшифровывать переписку, да и звонок висит в первой.
      for (const client of clients) {
        if (new URL(client.url).origin !== self.location.origin) continue
        await client.focus()
        if ('navigate' in client) await client.navigate(url).catch(() => {})
        return
      }
      await self.clients.openWindow(url)
    })()
  )
})
