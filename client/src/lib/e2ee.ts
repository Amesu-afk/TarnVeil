import { api } from './api'

// Сквозное шифрование личных сообщений (E2EE) на стороне клиента.
//
// Модель (выбрана: «бэкап ключа под паролем», только текст лички):
//  • У каждого пользователя пара ECDH-ключей (P-256).
//  • Открытый ключ лежит на сервере открыто — по нему мне шифруют.
//  • Приватный ключ шифруется ЗДЕСЬ, на клиенте, ключом из пароля (PBKDF2→AES-GCM) и в таком
//    виде хранится на сервере (бэкап). Сервер расшифровать его не может.
//  • Расшифрованный приватный ключ кэшируется на устройстве (IndexedDB), чтобы работать
//    между перезагрузками без повторного ввода пароля.
//  • Сообщение шифруется общим секретом ECDH(мой приватный, открытый собеседника) — он же
//    выводится и у собеседника как ECDH(его приватный, мой открытый). Формат: "e2e:v1:" + base64(iv|ct).
//
// Деградация: если у меня или у собеседника ещё нет ключа (не входил после релиза фичи) —
// сообщение уходит обычным текстом (сервер шифрует at-rest). Как только ключи есть у обоих —
// новая переписка идёт E2E. Старые сообщения без префикса всегда читаются как есть.

const E2E_PREFIX = 'e2e:v1:'
const IDB_NAME = 'tarnveil-e2ee'
const IDB_STORE = 'keys'
const PBKDF2_ITERS = 200_000

let token = ''
let meId = ''
let myPriv: CryptoKey | null = null
let loadPromise: Promise<void> | null = null
const peerPubCache = new Map<string, CryptoKey>() // userId → импортированный открытый ключ
const sharedCache = new Map<string, CryptoKey>() // userId → общий AES-ключ

const subtle = () => crypto.subtle
const enc = new TextEncoder()
const dec = new TextDecoder()

// --- base64 ↔ bytes ---
function b64encode(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}
function b64decode(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
// WebCrypto в свежих типах требует именно ArrayBuffer-backed данные (не SharedArrayBuffer) —
// приводим любой Uint8Array к чистому ArrayBuffer нужного диапазона.
function ab(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}

// --- IndexedDB: храним расшифрованный приватный ключ (CryptoKey) для этого устройства ---
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const r = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key)
    r.onsuccess = () => resolve(r.result as T)
    r.onerror = () => reject(r.error)
  })
}
async function idbSet(key: string, val: unknown): Promise<void> {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(val, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

// --- примитивы ---
function generatePair(): Promise<CryptoKeyPair> {
  return subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
}
async function exportPubB64(pub: CryptoKey): Promise<string> {
  return b64encode(await subtle().exportKey('spki', pub))
}
function importPubB64(b64: string): Promise<CryptoKey> {
  return subtle().importKey('spki', ab(b64decode(b64)), { name: 'ECDH', namedCurve: 'P-256' }, true, [])
}
async function deriveWrapKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', ab(enc.encode(password)), 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: ab(salt), iterations: PBKDF2_ITERS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}
// Приватный ключ → base64(salt|iv|ciphertext(pkcs8)), зашифрованный паролем.
async function wrapPriv(priv: CryptoKey, password: string): Promise<string> {
  const pkcs8 = await subtle().exportKey('pkcs8', priv)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveWrapKey(password, salt)
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, pkcs8))
  const out = new Uint8Array(16 + 12 + ct.byteLength)
  out.set(salt, 0)
  out.set(iv, 16)
  out.set(ct, 28)
  return b64encode(out.buffer)
}
async function unwrapPriv(blobB64: string, password: string): Promise<CryptoKey> {
  const raw = b64decode(blobB64)
  const salt = raw.subarray(0, 16)
  const iv = raw.subarray(16, 28)
  const ct = raw.subarray(28)
  const key = await deriveWrapKey(password, salt)
  const pkcs8 = await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
  return subtle().importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
}

async function getPeerPub(userId: string): Promise<CryptoKey | null> {
  const cached = peerPubCache.get(userId)
  if (cached) return cached
  try {
    const r = await api.keysOf(userId, token)
    if (!r.pubKey) return null // у собеседника ещё нет ключа
    const pub = await importPubB64(r.pubKey)
    peerPubCache.set(userId, pub)
    return pub
  } catch {
    return null
  }
}
async function getSharedKey(otherUserId: string): Promise<CryptoKey | null> {
  const cached = sharedCache.get(otherUserId)
  if (cached) return cached
  await ensureLoaded()
  if (!myPriv) return null
  const pub = await getPeerPub(otherUserId)
  if (!pub) return null
  const shared = await subtle().deriveKey(
    { name: 'ECDH', public: pub },
    myPriv,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
  sharedCache.set(otherUserId, shared)
  return shared
}

// Сериализовать и зашифровать ключ с помощью safeStorage (если доступно)
async function saveKeySecurely(uid: string, privKey: CryptoKey): Promise<void> {
  const electronSafeStorage = (window as any).electronSafeStorage
  if (electronSafeStorage) {
    try {
      const isAvail = await electronSafeStorage.isAvailable()
      if (isAvail) {
        const jwk = await subtle().exportKey('jwk', privKey)
        const encrypted = await electronSafeStorage.encrypt(JSON.stringify(jwk))
        await idbSet('self_encrypted', { uid, encryptedPriv: encrypted })
        // Удаляем незашифрованную копию из соображений безопасности
        try {
          const db = await idb()
          const tx = db.transaction(IDB_STORE, 'readwrite')
          tx.objectStore(IDB_STORE).delete('self')
        } catch {}
        return
      }
    } catch (e) {
      console.error('Failed to save key with safeStorage:', e)
    }
  }
  await idbSet('self', { uid, priv: privKey })
}

// Загрузить и дешифровать ключ
async function loadKeySecurely(uid: string): Promise<CryptoKey | null> {
  const electronSafeStorage = (window as any).electronSafeStorage
  if (electronSafeStorage) {
    try {
      const isAvail = await electronSafeStorage.isAvailable()
      if (isAvail) {
        const stored = await idbGet<{ uid: string; encryptedPriv: string }>('self_encrypted')
        if (stored && stored.uid === uid && stored.encryptedPriv) {
          const decrypted = await electronSafeStorage.decrypt(stored.encryptedPriv)
          const jwk = JSON.parse(decrypted)
          return await subtle().importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
        }
      }
    } catch (e) {
      console.error('Failed to load key with safeStorage:', e)
    }
  }
  const stored = await idbGet<{ uid: string; priv: CryptoKey }>('self')
  if (stored && stored.uid === uid && stored.priv) {
    return stored.priv
  }
  return null
}

// Восстановить приватный ключ с устройства (без пароля) — для перезагрузок.
async function ensureLoaded(): Promise<void> {
  if (myPriv) return
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const loaded = await loadKeySecurely(meId)
        if (loaded) myPriv = loaded
      } catch {
        /* ключа на устройстве нет — E2E будет неактивен до входа с паролем */
      }
    })()
  }
  await loadPromise
}

// --- публичный API ---

// Привязать модуль к текущей сессии. Зовём при монтировании данных приложения и при входе.
export function configure(t: string, uid: string): void {
  token = t
  if (uid !== meId) {
    meId = uid
    myPriv = null
    peerPubCache.clear()
    sharedCache.clear()
    loadPromise = null
  }
}

// Вызывается из Login сразу после входа — единственное место, где доступен пароль.
// Создаёт пару ключей (если её ещё нет) или расшифровывает приватный ключ паролём.
export async function bootstrapWithPassword(t: string, uid: string, password: string): Promise<void> {
  configure(t, uid)
  try {
    const mine = await api.keysMe(token)
    if (mine.pubKey && mine.encPrivKey) {
      myPriv = await unwrapPriv(mine.encPrivKey, password)
    } else {
      const pair = await generatePair()
      myPriv = pair.privateKey
      const pubB64 = await exportPubB64(pair.publicKey)
      const encPriv = await wrapPriv(pair.privateKey, password)
      await api.keysInit(pubB64, encPriv, token)
    }
    await saveKeySecurely(meId, myPriv)
  } catch {
    /* не вышло — личка продолжит работать без E2E (как раньше) */
  }
}

// Пере-шифровать приватный ключ новым паролем (при смене пароля). pubKey не меняется,
// поэтому вся прежняя переписка остаётся читаемой.
export async function rewrapForNewPassword(newPassword: string): Promise<void> {
  await ensureLoaded()
  if (!myPriv) return
  const encPriv = await wrapPriv(myPriv, newPassword)
  await api.keysRewrap(encPriv, token)
  await saveKeySecurely(meId, myPriv)
}

export function isEncrypted(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith(E2E_PREFIX)
}

// Активно ли E2E (есть ли расшифрованный приватный ключ на этом устройстве) — для индикатора в UI.
export async function isActive(): Promise<boolean> {
  await ensureLoaded()
  return myPriv !== null
}

// Можно ли шифровать переписку с этим собеседником (есть мой ключ И открытый ключ собеседника).
export async function canEncryptWith(otherUserId: string): Promise<boolean> {
  return (await getSharedKey(otherUserId)) !== null
}

// Зашифровать текст для собеседника. Если ключа нет (у меня или у него) — вернём как есть.
export async function encryptDmContent(otherUserId: string, plaintext: string): Promise<string> {
  if (!plaintext) return plaintext
  try {
    const key = await getSharedKey(otherUserId)
    if (!key) return plaintext
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, ab(enc.encode(plaintext))))
    const out = new Uint8Array(12 + ct.byteLength)
    out.set(iv, 0)
    out.set(ct, 12)
    return E2E_PREFIX + b64encode(out.buffer)
  } catch {
    return plaintext
  }
}

// Расшифровать сохранённый текст. Без префикса e2e — возвращаем как есть (старое/нешифрованное).
export async function decryptDmContent(otherUserId: string, stored: string): Promise<string> {
  if (!isEncrypted(stored)) return stored
  try {
    const key = await getSharedKey(otherUserId)
    if (!key) return '🔒 Зашифровано — войдите заново, чтобы прочитать'
    const raw = b64decode(stored.slice(E2E_PREFIX.length))
    const iv = raw.subarray(0, 12)
    const ct = raw.subarray(12)
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
    return dec.decode(pt)
  } catch {
    return '🔒 Не удалось расшифровать'
  }
}

// Расшифровать список сообщений ОДНОГО диалога (все с собеседником otherUserId),
// включая короткую цитату исходного сообщения у reply.
export async function decryptList<T extends { content: string; replyTo?: { content: string } | null }>(
  otherUserId: string,
  list: T[]
): Promise<T[]> {
  if (!list.some((m) => isEncrypted(m.content) || isEncrypted(m.replyTo?.content || ''))) return list
  return Promise.all(
    list.map(async (m) => {
      const content = isEncrypted(m.content) ? await decryptDmContent(otherUserId, m.content) : m.content
      const replyTo = m.replyTo
        ? {
            ...m.replyTo,
            content: isEncrypted(m.replyTo.content)
              ? await decryptDmContent(otherUserId, m.replyTo.content)
              : m.replyTo.content,
          }
        : m.replyTo
      return { ...m, content, replyTo } as T
    })
  )
}
