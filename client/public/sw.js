/* TarnVeil остаётся сетевым приложением: service worker намеренно не кэширует API,
   сообщения и вложения. Он нужен для двух вещей — установки PWA и Web Push. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})

// --- Доступ к тому же хранилищу ключей, что и у страницы ---
//
// Приватный ключ переписки лежит в IndexedDB обычным CryptoKey (см. lib/e2ee), а SW
// читает ту же базу того же origin. Поэтому уведомление умеет показать НАСТОЯЩИЙ текст
// сообщения, а не безликое «🔒 Новое сообщение». Ровно так же это устроено на Android,
// где ключ отдаётся системному слою уведомлений.
//
// Копий ключа мы не делаем и наружу его не отдаём: он только читается для расшифровки.
const IDB_NAME = 'tarnveil-e2ee'
const IDB_STORE = 'keys'
const E2E_PREFIX = 'e2e:v1:'
const PUSH_SESSION_KEY = 'push:session'

function idbGet(key) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onerror = () => done(null)
      req.onupgradeneeded = () => {
        // Базы ещё нет — значит, и ключей нет: создавать её здесь нечего.
        try {
          req.transaction.abort()
        } catch {
          /* уже закрыта */
        }
        done(null)
      }
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) return done(null)
        const get = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key)
        get.onsuccess = () => done(get.result ?? null)
        get.onerror = () => done(null)
      }
    } catch {
      done(null)
    }
  })
}

function b64ToBytes(b64) {
  const raw = atob(b64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

// Расшифровать текст сообщения тем же способом, что и страница: общий AES-ключ
// выводится ECDH из моего приватного и открытого ключа отправителя.
async function decryptMessage(data) {
  const stored = data.content
  if (!stored || !stored.startsWith(E2E_PREFIX) || !data.senderPubKey) return null
  try {
    const session = await idbGet(PUSH_SESSION_KEY)
    if (!session || !session.userId) return null
    const mine = await idbGet('self:' + session.userId)
    if (!mine || !mine.priv) return null

    const senderPub = await crypto.subtle.importKey(
      'spki',
      b64ToBytes(data.senderPubKey).buffer,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    )
    const shared = await crypto.subtle.deriveKey(
      { name: 'ECDH', public: senderPub },
      mine.priv,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    const raw = b64ToBytes(stored.slice(E2E_PREFIX.length))
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.subarray(0, 12) },
      shared,
      raw.subarray(12)
    )
    const text = new TextDecoder().decode(plain)
    // Вложение едет конвертом {"t":"…","fk":"…"} — показываем только текст.
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed.fk === 'string') return parsed.t || '📎 Вложение'
    } catch {
      /* обычный текст без конверта */
    }
    return text
  } catch {
    // Сообщение зашифровано другой парой (ключ сменили) — показываем что было.
    return null
  }
}

// Полный адрес аватарки отправителя. Медиа-токен живёт 12–24 часа и обновляется
// страницей; если он протух, браузер просто не покажет картинку — уведомление
// останется с общим значком.
async function avatarUrl(data) {
  if (!data.senderAvatar) return null
  try {
    const session = await idbGet(PUSH_SESSION_KEY)
    if (!session || !session.media) return null
    const base = session.api || self.location.origin
    return `${base}${data.senderAvatar}?t=${encodeURIComponent(session.media)}`
  } catch {
    return null
  }
}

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
  const isDm = data.type === 'dm'

  event.waitUntil(
    (async () => {
      const decrypted = isDm ? await decryptMessage(data) : null
      await self.registration.showNotification(payload.title || 'TarnVeil', {
        body: decrypted || payload.body || '',
        // Аватарка отправителя вместо общего значка: видно, КТО написал, ещё до чтения.
        // Раздача /uploads закрыта подписью, поэтому подставляем медиа-токен получателя.
        icon: (await avatarUrl(data)) || '/favicon-192.png',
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
        // Ответить текстом прямо в уведомлении браузер не умеет (это есть только у
        // нативных приложений), поэтому «Ответить» открывает переписку. Зато «Прочитано»
        // делает всё на месте — окно ради этого открывать не нужно.
        actions: isDm
          ? [
              { action: 'open', title: 'Ответить' },
              { action: 'read', title: 'Прочитано' },
            ]
          : undefined,
        data,
      })
    })()
  )
})

// Отметить переписку прочитанной, не открывая приложение. Токен лежит рядом с ключом,
// его кладёт страница при входе (см. lib/e2ee).
async function markRead(fromUserId) {
  const session = await idbGet(PUSH_SESSION_KEY)
  if (!session || !session.token) return
  const res = await fetch((session.api || '') + '/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.token },
    body: JSON.stringify({ kind: 'dm', refId: fromUserId }),
  }).catch(() => null)
  if (!res || !res.ok) return

  // Открытым вкладкам об этом никто больше не расскажет: счётчик непрочитанного живёт
  // в их памяти, сервер о нём не оповещает. Без этой строчки человек нажимал «Прочитано»
  // в уведомлении, на сервере всё отмечалось, а значок в приложении продолжал гореть.
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const client of clients) client.postMessage({ type: 'dm-read', userId: fromUserId })
}

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {}
  event.notification.close()

  if (event.action === 'read' && data.fromUserId) {
    event.waitUntil(markRead(data.fromUserId))
    return
  }

  const url = targetUrl(data)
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
