import { invoke } from '@tauri-apps/api/core'
import { api } from './api'
import { IS_TAURI } from './platform'
import { syncNativeNotificationSession } from './nativeNotifications'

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
// Мой открытый ключ с сервера: собеседник видит именно его, поэтому и сверять надо его,
// а не выведенный из пары в памяти. Меняется только при пересоздании пары.
let myPubB64: string | null = null
const sharedCache = new Map<string, CryptoKey>() // userId → общий AES-ключ

const subtle = () => crypto.subtle
const enc = new TextEncoder()
const dec = new TextDecoder()

async function syncNativeKey(): Promise<void> {
  if (!token || !meId || !myPriv) return
  try {
    const pkcs8 = await subtle().exportKey('pkcs8', myPriv)
    await syncNativeNotificationSession({ userId: meId, authToken: token, privateKeyPkcs8: b64encode(pkcs8) })
  } catch (error) {
    console.error('Failed to sync E2EE key with Android notification service:', error)
  }
}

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
async function exportPublicFromPrivateB64(priv: CryptoKey): Promise<string> {
  const jwk = await subtle().exportKey('jwk', priv)
  if (!jwk.kty || !jwk.crv || !jwk.x || !jwk.y) throw new Error('Приватный ключ не содержит открытой части')
  const publicKey = await subtle().importKey(
    'jwk',
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  )
  return exportPubB64(publicKey)
}
export async function publicKeyMatchesPrivate(priv: CryptoKey, expectedPubB64: string): Promise<boolean> {
  try {
    return (await exportPublicFromPrivateB64(priv)) === expectedPubB64
  } catch {
    return false
  }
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

// ОС-шифрование ключа «в покое»: Electron — safeStorage из preload (DPAPI),
// Tauri — наши Rust-команды с тем же DPAPI (src-tauri/src/secure.rs).
// Зашифрованный блоб в обоих случаях живёт в IndexedDB; в вебе моста нет —
// откатываемся на хранение CryptoKey как есть (браузеру больше нечем шифровать).
interface SecureStorageBridge {
  isAvailable(): Promise<boolean>
  encrypt(text: string): Promise<string>
  decrypt(text: string): Promise<string>
}

function secureStorage(): SecureStorageBridge | null {
  const electron = (window as { electronSafeStorage?: SecureStorageBridge }).electronSafeStorage
  if (electron) return electron
  if (IS_TAURI) {
    return {
      isAvailable: () => invoke<boolean>('secure_is_available'),
      encrypt: (text) => invoke<string>('secure_encrypt', { plaintext: text }),
      decrypt: (text) => invoke<string>('secure_decrypt', { ciphertext: text }),
    }
  }
  return null
}

// Сериализовать и зашифровать ключ с помощью ОС-хранилища (если доступно)
async function saveKeySecurely(uid: string, privKey: CryptoKey): Promise<void> {
  const storage = secureStorage()
  if (storage) {
    try {
      const isAvail = await storage.isAvailable()
      if (isAvail) {
        const jwk = await subtle().exportKey('jwk', privKey)
        const encrypted = await storage.encrypt(JSON.stringify(jwk))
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
  const storage = secureStorage()
  if (storage) {
    try {
      const isAvail = await storage.isAvailable()
      if (isAvail) {
        const stored = await idbGet<{ uid: string; encryptedPriv: string }>('self_encrypted')
        if (stored && stored.uid === uid && stored.encryptedPriv) {
          const decrypted = await storage.decrypt(stored.encryptedPriv)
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
        if (loaded) {
          myPriv = loaded
          await syncNativeKey()
        }
      } catch {
        /* ключа на устройстве нет — E2E будет неактивен до входа с паролем */
      }
    })()
  }
  await loadPromise
}

// --- публичный API ---

// Привязать модуль к текущей сессии. Эта часть не делает I/O, поэтому её можно
// безопасно вызвать до рендеринга дочерних страниц, которым нужен актуальный токен.
export function configure(t: string, uid: string): void {
  token = t
  if (uid !== meId) {
    meId = uid
    myPriv = null
    myPubB64 = null
    peerPubCache.clear()
    sharedCache.clear()
    loadPromise = null
  }
}

// Побочные эффекты (Android Keystore и IndexedDB) запускаем только из effect/логина,
// а не на каждом React-render из-за presence, непрочитанных сообщений или статуса.
export function activate(t: string, uid: string): void {
  configure(t, uid)
  void syncNativeNotificationSession({ userId: uid, authToken: t }).catch(() => {})
  // Migrate the cached WebCrypto key to the Android Keystore-backed store even
  // when this account has no existing conversations to decrypt on startup.
  void ensureLoaded()
}

// Вызывается из Login сразу после входа — единственное место, где доступен пароль.
// Создаёт пару ключей (если её ещё нет) или расшифровывает приватный ключ паролём.
// После административного сброса серверный бэкап всё ещё закрыт прежним паролем:
// в этом случае сохраняем историю, поднимая совпадающий приватный ключ с устройства.
export async function bootstrapWithPassword(t: string, uid: string, password: string): Promise<void> {
  activate(t, uid)
  try {
    await ensureLoaded()
    const mine = await api.keysMe(token)
    if (mine.pubKey || mine.encPrivKey) {
      if (!mine.pubKey || !mine.encPrivKey) {
        myPriv = null
        return
      }
      myPubB64 = mine.pubKey
      try {
        myPriv = await unwrapPriv(mine.encPrivKey, password)
      } catch {
        const localPrivateKey = myPriv
        if (!localPrivateKey || !(await publicKeyMatchesPrivate(localPrivateKey, mine.pubKey))) {
          myPriv = null
          return
        }
        myPriv = localPrivateKey
      }
    } else {
      const pair = await generatePair()
      myPriv = pair.privateKey
      const pubB64 = await exportPubB64(pair.publicKey)
      myPubB64 = pubB64
      const encPriv = await wrapPriv(pair.privateKey, password)
      await api.keysInit(pubB64, encPriv, token)
    }
    await saveKeySecurely(meId, myPriv)
    await syncNativeKey()
  } catch {
    /* Ключ не меняем: ForcedPasswordChange либо перешифрует локальную пару,
       либо явно создаст новую, если восстановление идёт на новом устройстве. */
  }
}

export interface RewrapResult {
  encPrivKey: string | null
  pubKey?: string | null
}

export interface RewrapOptions {
  // Разрешить создать НОВУЮ пару взамен уже опубликованной. Это обрывает связь со всей
  // прежней перепиской, поэтому согласие даёт только экран восстановления: там временный
  // пароль администратора не открывает серверный бэкап, и без новой пары пользователь на
  // новом устройстве вообще не смог бы задать себе пароль. Обычная смена пароля и
  // закрепление гостя обязаны в этой ситуации отказать, а не молча ротировать ключ.
  allowNewKeyPair?: boolean
}

// Пере-шифровать приватный ключ новым паролем (при смене пароля/закреплении гостя).
// Пара НЕ меняется, если локальному ключу соответствует опубликованный открытый —
// тогда прежняя переписка остаётся читаемой. Замена пары — только с allowNewKeyPair.
export async function prepareRewrapForNewPassword(
  newPassword: string,
  options: RewrapOptions = {}
): Promise<RewrapResult> {
  await ensureLoaded()
  const mine = await api.keysMe(token)
  // Локальный ключ годится, только если ему соответствует опубликованный открытый:
  // собеседники шифруют именно в него, так что авторитет здесь сервер, а не устройство.
  if (myPriv && (!mine.pubKey || (await publicKeyMatchesPrivate(myPriv, mine.pubKey)))) {
    const pubKey = mine.pubKey ?? myPubB64 ?? (await exportPublicFromPrivateB64(myPriv))
    myPubB64 = pubKey
    return {
      encPrivKey: await wrapPriv(myPriv, newPassword),
      ...(mine.pubKey ? {} : { pubKey })
    }
  }
  // Дальше остаётся только новая пара. Если на сервере уже что-то лежит — это разрыв
  // с прежней перепиской, и делать его без явного согласия нельзя (см. RewrapOptions).
  if ((mine.pubKey || mine.encPrivKey) && !options.allowNewKeyPair) {
    throw new Error(
      myPriv
        ? 'Ключ этого устройства не совпадает с ключом переписки. Смените пароль там, где личная переписка открывается.'
        : 'Не удалось открыть ключ шифрования на этом устройстве. Смените пароль с устройства, где уже доступна личная переписка.'
    )
  }
  const pair = await generatePair()
  myPriv = pair.privateKey
  const pubB64 = await exportPubB64(pair.publicKey)
  myPubB64 = pubB64
  sharedCache.clear()
  const encPriv = await wrapPriv(pair.privateKey, newPassword)
  await saveKeySecurely(meId, myPriv)
  await syncNativeKey()
  return { encPrivKey: encPriv, pubKey: pubB64 }
}

// Совместимость для старых потоков: новый путь передаёт результат
// prepareRewrapForNewPassword вместе со сменой пароля одной транзакцией на API.
export async function rewrapForNewPassword(newPassword: string, freshToken?: string): Promise<void> {
  if (freshToken) token = freshToken
  const res = await prepareRewrapForNewPassword(newPassword)
  if (!res.encPrivKey) return
  await api.keysRewrap(res.encPrivKey, token)
  const privateKey = myPriv
  if (!privateKey) throw new Error('Локальный ключ шифрования недоступен')
  await saveKeySecurely(meId, privateKey)
}

export function isEncrypted(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith(E2E_PREFIX)
}

// Статус E2E для конкретного собеседника — единая точка правды для индикатора в шапке диалога
// и для решения «шифровать ли вложение» на этапе загрузки файла.
//  - 'unavailable'    — на этом устройстве нет расшифрованного приватного ключа (bootstrap не удался)
//  - 'peer-not-ready' — мой ключ есть, но у собеседника ключа ещё нет (не заходил после релиза E2EE)
//  - 'active'         — общий ключ выводится, можно шифровать
export async function getStatus(otherUserId: string): Promise<'active' | 'peer-not-ready' | 'unavailable'> {
  await ensureLoaded()
  if (!myPriv) return 'unavailable'
  const key = await getSharedKey(otherUserId)
  return key ? 'active' : 'peer-not-ready'
}

// --- сверка отпечатков ---

// Код безопасности пары: SHA-256 от двух ОТКРЫТЫХ ключей, отсортированных
// лексикографически — поэтому он одинаков у обоих собеседников, кто бы ни открыл окно.
// Сравнивается голосом или другим каналом: совпал — значит сервер не подменил ключи
// (единственная дыра в этой схеме, ключи-то приходят от него).
// 24 байта дайджеста → 6 групп по 5 цифр (~100 бит) — читается вслух за один присест.
export async function safetyCodeFor(pubA: string, pubB: string): Promise<string> {
  const [x, y] = [pubA, pubB].sort()
  const digest = new Uint8Array(await subtle().digest('SHA-256', ab(enc.encode(`${x}|${y}`))))
  const groups: string[] = []
  for (let i = 0; i < 6; i++) {
    const n = (digest[i * 4] << 24) | (digest[i * 4 + 1] << 16) | (digest[i * 4 + 2] << 8) | digest[i * 4 + 3]
    groups.push(String((n >>> 0) % 100000).padStart(5, '0'))
  }
  return groups.join(' ')
}

// Код для конкретного диалога. null — сверять нечего (нет моего ключа или ключа собеседника).
export async function safetyCode(otherUserId: string): Promise<string | null> {
  await ensureLoaded()
  if (!myPriv) return null
  const peer = await getPeerPub(otherUserId)
  if (!peer) return null
  try {
    const mineB64: string | null = myPubB64 ?? ((await api.keysMe(token)).pubKey || null)
    if (!mineB64) return null
    myPubB64 = mineB64
    const peerB64 = b64encode(await subtle().exportKey('spki', peer))
    return await safetyCodeFor(mineB64, peerB64)
  } catch {
    return null
  }
}

export type DmEncryptResult =
  | { ok: true; encrypted: boolean; content: string } // encrypted:false — ключей нет, это ожидаемо
  | { ok: false } // ключи были у обоих, но сама операция шифрования упала — вызывающий должен спросить пользователя

// Зашифровать текст для собеседника. Отсутствие ключа (у меня или у него) — не ошибка,
// возвращаем как есть с encrypted:false. ok:false — только если ключ есть, но сам subtle.encrypt
// неожиданно упал; это единственный случай, когда молча отправлять как есть нельзя.
export async function encryptDmContent(otherUserId: string, plaintext: string): Promise<DmEncryptResult> {
  const key = await getSharedKey(otherUserId)
  if (!key || !plaintext) return { ok: true, encrypted: false, content: plaintext }
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, ab(enc.encode(plaintext))))
    const out = new Uint8Array(12 + ct.byteLength)
    out.set(iv, 0)
    out.set(ct, 12)
    return { ok: true, encrypted: true, content: E2E_PREFIX + b64encode(out.buffer) }
  } catch {
    return { ok: false }
  }
}

interface DecryptedDm {
  text: string
  fileKey: string | null
}

// Расшифровать текст и снять конверт вложения, если он внутри (см. encryptFile — ключ файла
// едет как {"t":"...","fk":"..."} внутри зашифрованного текста сообщения).
async function decryptDmMessage(otherUserId: string, stored: string): Promise<DecryptedDm> {
  if (!isEncrypted(stored)) return { text: stored, fileKey: null }
  try {
    const key = await getSharedKey(otherUserId)
    if (!key) return { text: '🔒 Зашифровано — войдите заново, чтобы прочитать', fileKey: null }
    const raw = b64decode(stored.slice(E2E_PREFIX.length))
    const iv = raw.subarray(0, 12)
    const ct = raw.subarray(12)
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
    const plain = dec.decode(pt)
    try {
      const parsed = JSON.parse(plain)
      if (parsed && typeof parsed.fk === 'string') return { text: parsed.t ?? '', fileKey: parsed.fk }
    } catch {
      /* обычный текст без конверта вложения — оставляем как есть */
    }
    return { text: plain, fileKey: null }
  } catch {
    return { text: '🔒 Не удалось расшифровать', fileKey: null }
  }
}

// Расшифровать сохранённый текст. Без префикса e2e — возвращаем как есть (старое/нешифрованное).
export async function decryptDmContent(otherUserId: string, stored: string): Promise<string> {
  return (await decryptDmMessage(otherUserId, stored)).text
}

// Расшифровать список сообщений ОДНОГО диалога (все с собеседником otherUserId), включая
// короткую цитату исходного сообщения у reply. fileKey (если есть) — ключ вложения этого сообщения.
export async function decryptList<T extends { content: string; replyTo?: { content: string } | null }>(
  otherUserId: string,
  list: T[]
): Promise<(T & { fileKey?: string | null })[]> {
  if (!list.some((m) => isEncrypted(m.content) || isEncrypted(m.replyTo?.content || ''))) return list
  return Promise.all(
    list.map(async (m) => {
      let content = m.content
      let fileKey: string | null = null
      if (isEncrypted(m.content)) {
        const decoded = await decryptDmMessage(otherUserId, m.content)
        content = decoded.text
        fileKey = decoded.fileKey
      }
      const replyTo = m.replyTo
        ? {
            ...m.replyTo,
            content: isEncrypted(m.replyTo.content)
              ? await decryptDmContent(otherUserId, m.replyTo.content)
              : m.replyTo.content,
          }
        : m.replyTo
      return { ...m, content, replyTo, fileKey }
    })
  )
}

// Шифрование вложений личных сообщений — одноразовым случайным AES-256-GCM ключом (не общим
// ключом переписки: компрометация одного файла не расшифрует остальные). Ключ едет внутри уже
// зашифрованного текста сообщения (см. decryptDmMessage). Метаданные (имя/mime) не прячем —
// шифруем только содержимое, это «минимальный хороший вариант», не полная маскировка.
export async function encryptFile(file: File): Promise<{ blob: Blob; keyB64: string }> {
  const key = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
  const raw = new Uint8Array(await subtle().exportKey('raw', key))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const buf = await file.arrayBuffer()
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, buf))
  const out = new Uint8Array(12 + ct.byteLength)
  out.set(iv, 0)
  out.set(ct, 12)
  return { blob: new Blob([out], { type: file.type }), keyB64: b64encode(ab(raw)) }
}

// Расшифровать скачанное вложение (получатель) — keyB64 берётся из fileKey расшифрованного сообщения.
export async function decryptFile(cipherBuf: ArrayBuffer, keyB64: string, mimeType: string): Promise<Blob> {
  const key = await subtle().importKey('raw', ab(b64decode(keyB64)), 'AES-GCM', false, ['decrypt'])
  const bytes = new Uint8Array(cipherBuf)
  const iv = bytes.subarray(0, 12)
  const ct = bytes.subarray(12)
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
  return new Blob([pt], { type: mimeType })
}
