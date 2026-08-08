/* TarnVeil остаётся сетевым приложением: service worker нужен для установки PWA,
   но намеренно не кэширует API, сообщения или вложения. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})
