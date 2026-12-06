import { invoke } from '@tauri-apps/api/core'
import { api } from '../net/api'
import { IS_TAURI } from '../platform/platform'
import { ADMIN_ESCROW_PUBLIC_KEY, escrowEnabled } from './escrowKey'
import { syncNativeNotificationSession } from '../platform/nativeNotifications'
import { currentToken, onTokenRenewed } from '../net/sessionToken'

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
// Формат v2: "e2e:v2:" + base64(iv(12) | keyFingerprint(4) | ciphertext+tag).
// Фингерпринт = первые 4 байта SHA-256 от выведенных байтов AES-ключа (те же байты,
// из которых выводится ключ у обеих сторон) — он привязывает сообщение к КОНКРЕТНОЙ
// паре ключей и потоку (main/secret), а AES-GCM работает с AAD, включающим этот
// фингерпринт и поток. Побочный эффект, ради которого всё затевалось: у получателя
// больше нет «слепого перебора» retired-пар — блоб сам говорит, каким ключом его
// зашифровали, и подменный блоб от злой середины не раскрыть старым ключом.
const E2E_V2_PREFIX = 'e2e:v2:'
const KEY_FP_LEN = 4
const IV_LEN = 12
// Все оболочки из этого дерева читают v2: web/Electron/Tauri — этот же ридер,
// Android — E2ECodec.decryptV2, — поэтому писатель по умолчанию пишет v2.
// v1 (без AAD и без привязки к паре) остаётся только форматом чтения старых
// сообщений; сеттер оставлен откатом волны на случай совместимости.
let e2eeWriteVersion: 1 | 2 = 2
export function setE2eeWriteVersion(v: 1 | 2): void {
  e2eeWriteVersion = v
}
export function getE2eeWriteVersion(): 1 | 2 {
  return e2eeWriteVersion
}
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
const sharedCache = new Map<string, SharedBundle>() // userId → общий AES-ключ + фингерпринт пары

// Секретные чаты: отдельная ECDH-пара и Secret Master Key (SMK). SMK не входит
// в цепочку Master Key и не оборачивается escrow/admin_code — иначе «секретный»
// чат оставался бы читаемым для владельца escrow-ключа.
export type DmThread = 'main' | 'secret'
export type SecretKeyStatus = 'active' | 'peer-not-ready' | 'no-local-key' | 'not-configured'
let secretPriv: CryptoKey | null = null
let secretSmk: CryptoKey | null = null
let secretPubB64: string | null = null
let secretLoadPromise: Promise<void> | null = null
const secretPeerPubCache = new Map<string, CryptoKey>()
const secretPeerPubB64Cache = new Map<string, string>()
const secretSharedCache = new Map<string, SharedBundle>()

const subtle = () => crypto.subtle
const enc = new TextEncoder()
const dec = new TextDecoder()

async function syncNativeKey(): Promise<void> {
  if (!token || !meId || !myPriv) return
  try {
    const pkcs8 = await subtle().exportKey('pkcs8', myPriv)
    await syncNativeNotificationSession({ userId: meId, authToken: currentToken(token), privateKeyPkcs8: b64encode(pkcs8) })
  } catch (error) {
    console.error('Failed to sync E2EE key with Android notification service:', error)
  }
}
// Быстрый ответ из уведомления Android ходит на сервер сам, с токеном из своего хранилища.
// Продлённую сессию отдаём и туда, иначе его копия истекла бы, пока приложение живо.
onTokenRenewed(() => void syncNativeKey())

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
// Проверочное значение кода восстановления — им сервер убеждается, что код у человека
// действительно есть (/auth/recover), не зная самого кода.
//
// Соль ФИКСИРОВАННАЯ и своя, не такая, как у обёрток: те солятся случайными 16 байтами
// на каждую обёртку. Благодаря этому выведенное здесь значение не совпадает ни с одним
// ключом обёртки, и утечка базы с этими отпечатками не открывает переписку — она лишь
// позволяет перебирать код в офлайне, а он длиной ≈124 бита.
//
// Сам код на сервер не уходит по-прежнему. Это важно: код открывает Master Key, и если
// бы сервер видел код, он мог бы прочитать всю переписку — то есть E2EE бы кончилось.
const RECOVERY_VERIFIER_SALT = 'tarnveil-recovery-verifier-v1'

export async function deriveRecoveryVerifier(rawCode: string): Promise<string> {
  const code = normalizeRecoveryCode(rawCode)
  if (!code) throw new Error('Код восстановления введён не полностью')
  const base = await subtle().importKey('raw', ab(enc.encode(code)), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', salt: ab(enc.encode(RECOVERY_VERIFIER_SALT)), iterations: PBKDF2_ITERS, hash: 'SHA-256' },
    base,
    256
  )
  return b64encode(bits)
}

// Любые байты → base64(salt|iv|ciphertext) под ключом из секрета. Один формат на все
// обёртки: приватный ключ под паролём, Master Key под паролём, кодом или чем угодно ещё.
async function wrapBytes(payload: ArrayBuffer, secret: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveWrapKey(secret, salt)
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, payload))
  const out = new Uint8Array(16 + 12 + ct.byteLength)
  out.set(salt, 0)
  out.set(iv, 16)
  out.set(ct, 28)
  return b64encode(out.buffer)
}

async function unwrapBytes(blobB64: string, secret: string): Promise<ArrayBuffer> {
  const raw = b64decode(blobB64)
  const key = await deriveWrapKey(secret, raw.subarray(0, 16))
  return subtle().decrypt({ name: 'AES-GCM', iv: ab(raw.subarray(16, 28)) }, key, ab(raw.subarray(28)))
}

// Приватный ключ → base64(salt|iv|ciphertext(pkcs8)), зашифрованный паролем.
// Экспортирован парой к unwrapPriv: тестам нужно собирать обёртки так же, как их
// собирает рабочий код, иначе проверялась бы не та схема.
export async function wrapPriv(priv: CryptoKey, password: string): Promise<string> {
  return wrapBytes(await subtle().exportKey('pkcs8', priv), password)
}
// Экспортирован ради теста кругового обхода: именно этой функцией клиент открывает
// encPrivKey при входе, поэтому проверять восстановление надо через неё, а не через
// повторную реализацию того же формата в тесте.
export async function unwrapPriv(blobB64: string, password: string): Promise<CryptoKey> {
  const pkcs8 = await unwrapBytes(blobB64, password)
  return subtle().importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
}

// --- Master Key ---
//
// 32 случайных байта, не выведенные ни из чего. Оборачивает приватный ключ переписки;
// сам живёт в нескольких независимых обёртках (см. MasterKeyWrapper на сервере).
//
// Зачем индирекция: пока ключ переписки был закрыт напрямую паролём, смена пароля
// означала перешифровку данных, а невозможность её выполнить — право создать новую
// пару, то есть уничтожить историю. Master Key разрывает эту связь: пароль оборачивает
// его, а не данные, и открывается он ЛЮБОЙ живой обёрткой.

function generateMasterKey(): Promise<CryptoKey> {
  // extractable: обёртки делаются из сырых байтов ключа
  return subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

async function importMasterKey(raw: ArrayBuffer): Promise<CryptoKey> {
  return subtle().importKey('raw', raw, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

export async function wrapMasterKey(umk: CryptoKey, secret: string): Promise<string> {
  return wrapBytes(await subtle().exportKey('raw', umk), secret)
}

export async function unwrapMasterKey(blobB64: string, secret: string): Promise<CryptoKey> {
  return importMasterKey(await unwrapBytes(blobB64, secret))
}

export async function sealMasterKeyToEscrow(umk: CryptoKey, escrowPubB64: string): Promise<string> {
  return sealBytesToEscrow(await subtle().exportKey('raw', umk), escrowPubB64)
}

// Приватный ключ переписки под Master Key. Пароль тут не участвует вообще — в этом
// и весь смысл: сменить пароль можно, не касаясь данных.
export async function wrapPrivWithMaster(priv: CryptoKey, umk: CryptoKey): Promise<string> {
  const pkcs8 = await subtle().exportKey('pkcs8', priv)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, umk, pkcs8))
  const out = new Uint8Array(12 + ct.byteLength)
  out.set(iv, 0)
  out.set(ct, 12)
  return b64encode(out.buffer)
}

export async function unwrapPrivWithMaster(blobB64: string, umk: CryptoKey): Promise<CryptoKey> {
  const raw = b64decode(blobB64)
  const pkcs8 = await subtle().decrypt({ name: 'AES-GCM', iv: ab(raw.subarray(0, 12)) }, umk, ab(raw.subarray(12)))
  return subtle().importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
}

// Собрать полный набор обёрток для Master Key. Все, какие можем сделать здесь и сейчас:
// недостающая обёртка — это отсутствующий путь назад, а лишних тут не бывает.
async function buildMasterWrappers(
  umk: CryptoKey,
  password: string,
  ownCode?: string | null
): Promise<{ kind: string; ciphertext: string; sealedSecret?: string }[]> {
  const wrappers: { kind: string; ciphertext: string; sealedSecret?: string }[] = [
    { kind: 'password', ciphertext: await wrapMasterKey(umk, password) }
  ]
  if (ownCode) wrappers.push({ kind: 'recovery_code', ciphertext: await wrapMasterKey(umk, ownCode) })
  if (escrowEnabled()) {
    try {
      wrappers.push({ kind: 'escrow', ciphertext: await sealMasterKeyToEscrow(umk, ADMIN_ESCROW_PUBLIC_KEY) })
      const adminCode = generateRecoveryCode()
      wrappers.push({
        kind: 'admin_code',
        ciphertext: await wrapMasterKey(umk, adminCode),
        sealedSecret: await sealTextToEscrow(adminCode, ADMIN_ESCROW_PUBLIC_KEY)
      })
    } catch (error) {
      // Вход из-за резервных копий не рушим: допишутся при следующем.
      console.error('Не удалось запечатать Master Key на ключ администратора:', error)
    }
  }
  return wrappers
}

// Открыть Master Key любым доступным секретом и достать из него ключ переписки.
// Возвращает null, если ни одна обёртка не подошла — тогда вызывающий идёт по
// legacy-пути через encPrivKey.
async function openMasterChain(secret: string): Promise<{ umk: CryptoKey; priv: CryptoKey } | null> {
  let master: Awaited<ReturnType<typeof api.keysMaster>>
  try {
    master = await api.keysMaster(token)
  } catch {
    return null
  }
  if (!master.mkEncPrivKey || !master.wrappers?.length) return null

  for (const wrapper of master.wrappers) {
    let umk: CryptoKey
    try {
      umk = await unwrapMasterKey(wrapper.ciphertext, secret)
    } catch {
      continue // не этим секретом закрыта эта обёртка
    }
    try {
      const priv = await unwrapPrivWithMaster(master.mkEncPrivKey, umk)
      // Ключ переписки должен соответствовать опубликованному открытому: авторитет —
      // сервер, а не то, что удалось расшифровать.
      if (master.pubKey && !(await publicKeyMatchesPrivate(priv, master.pubKey))) continue
      return { umk, priv }
    } catch {
      continue
    }
  }
  return null
}

// Master Key в памяти сессии: нужен, чтобы при смене пароля перевернуть ОДНУ обёртку,
// не трогая ключ переписки.
let myMaster: CryptoKey | null = null

export function hasMasterKey(): boolean {
  return !!myMaster
}

type MasterSnapshot = Awaited<ReturnType<typeof api.keysMaster>>

function isMasterVersionConflictError(error: unknown): boolean {
  return !!error && typeof error === 'object' &&
    'data' in error && !!error.data && typeof error.data === 'object' &&
    'code' in error.data && error.data.code === 'master_version_conflict'
}

// После CAS-конфликта snapshot мог уже содержать другой Master Key. Дописывать
// обёртки локального myMaster к нему нельзя: проверяем, что серверный
// mkEncPrivKey открывается тем же ключом и ведёт к той же паре переписки.
async function masterMatchesLocalKeys(
  master: MasterSnapshot,
  localMaster: CryptoKey,
  localPrivate: CryptoKey
): Promise<boolean> {
  if (!master.mkEncPrivKey) return false
  try {
    if (master.pubKey && !(await publicKeyMatchesPrivate(localPrivate, master.pubKey))) return false
    const serverPrivate = await unwrapPrivWithMaster(master.mkEncPrivKey, localMaster)
    return await publicKeyMatchesPrivate(serverPrivate, await exportPublicFromPrivateB64(localPrivate))
  } catch {
    return false
  }
}

// --- Передача ключей между устройствами (QR-вход) ---
//
// Экспорт возможен, только пока Master Key в памяти: после перезагрузки без
// пароля его нечем открыть. Возвращаем null — вызывающий подтвердит вход без
// переноса ключей, и новый девайс честно покажет замки на личной переписке.

export async function exportMasterKeyB64(): Promise<string | null> {
  try {
    await ensureLoaded()
    if (!myMaster) return null
    return b64encode(await subtle().exportKey('raw', myMaster))
  } catch {
    return null
  }
}

// Принять Master Key, зашифрованный подтвердившим устройством, и снова открыть
// из него ключ переписки. Открытый ключ сверяем с опубликованным: авторитет —
// сервер, а не blob, который удалось расшифровать.
export async function adoptMasterKeyB64(rawB64: string): Promise<boolean> {
  try {
    const umk = await importMasterKey(ab(b64decode(rawB64)))
    const master = await api.keysMaster(token)
    if (!master.mkEncPrivKey) return false
    const priv = await unwrapPrivWithMaster(master.mkEncPrivKey, umk)
    if (master.pubKey && !(await publicKeyMatchesPrivate(priv, master.pubKey))) return false
    myMaster = umk
    myPriv = priv
    myPubB64 = master.pubKey ?? null
    await saveMasterSecurely(meId, umk)
    await saveKeySecurely(meId, priv)
    await syncNativeKey()
    loadPromise = Promise.resolve()
    return true
  } catch {
    return false
  }
}

// Завести Master Key, если его ещё нет, либо дополнить недостающие обёртки.
// Вызывается при входе — там пароль и ключ переписки доступны одновременно.
export async function ensureMasterKey(password: string, ownCode?: string | null): Promise<void> {
  if (!myPriv) return
  const localPrivate = myPriv
  try {
    let master = await api.keysMaster(token)

    if (master.mkVersion > 0 && master.mkEncPrivKey) {
      // Master Key уже есть. Если он открылся при входе — досоздаём недостающие
      // обёртки (например, аккаунт заходит впервые после появления эскроу).
      if (!myMaster) {
        // Ключ переписки подняли, а Master Key не открылся. Так выходит после
        // административного восстановления: encPrivKey перешифрован временным
        // паролём, а обёртки Master Key остались от забытого. Уйти отсюда просто так
        // значит похоронить путь «пароль → Master Key» навсегда — myMaster сам собой
        // больше не появится, и сюда мы будем возвращаться с тем же результатом.
        //
        // Поэтому пересобираем Master Key вокруг ТОГО ЖЕ ключа переписки. Историю это
        // не трогает: меняется только то, чем закрыт ключ. Прямые обёртки под кодом
        // восстановления и на эскроу-ключ (recoveryEncPrivKey и соседи) лежат отдельно
        // и переживают пересборку — ни один путь назад не теряется.
        if (master.pubKey && !(await publicKeyMatchesPrivate(localPrivate, master.pubKey))) return
        const fresh = await generateMasterKey()
        try {
          await api.keysMasterSave(
            {
              mkEncPrivKey: await wrapPrivWithMaster(localPrivate, fresh),
              wrappers: await buildMasterWrappers(fresh, password, ownCode),
              // Прежние обёртки закрывают уже мёртвый Master Key: оставить их — значит
              // копить мусор, который openMasterChain будет перебирать при каждом входе.
              reset: true,
              expectedMkVersion: master.mkVersion
            },
            token,
            password
          )
        } catch (error) {
          if (isMasterVersionConflictError(error)) {
            // Другое устройство уже изменило ключ. Обновляем snapshot, но не
            // повторяем reset: иначе мы затрём результат его работы.
            await api.keysMaster(token)
            return
          }
          throw error
        }
        myMaster = fresh
        await saveMasterSecurely(meId, fresh)
        return
      }
      const localMaster = myMaster
      for (let attempt = 0; attempt < 3; attempt++) {
        const have = new Set(master.wrappers.map((w) => w.kind))
        if (master.hasEscrowWrapper) have.add('escrow')
        if (have.has('admin_code')) have.add('admin_code')
        const all = await buildMasterWrappers(localMaster, password, ownCode)
        const missing = all.filter((w) => !have.has(w.kind))
        if (!missing.length) return
        try {
          await api.keysMasterSave(
            { wrappers: missing, expectedMkVersion: master.mkVersion },
            token,
            password
          )
          return
        } catch (error) {
          if (!isMasterVersionConflictError(error)) throw error
          master = await api.keysMaster(token)
          // Повторяем только добавление обёрток и только если refreshed snapshot
          // по-прежнему описывает тот же Master Key/ключ переписки.
          if (!(await masterMatchesLocalKeys(master, localMaster, localPrivate))) return
        }
      }
      return
    }

    // Перехода ещё не было: заводим Master Key вокруг СУЩЕСТВУЮЩЕГО ключа переписки.
    // Сообщения не перешифровываются — меняется только то, чем закрыт ключ.
    const umk = await generateMasterKey()
    try {
      await api.keysMasterSave(
        {
          mkEncPrivKey: await wrapPrivWithMaster(localPrivate, umk),
          wrappers: await buildMasterWrappers(umk, password, ownCode),
          expectedMkVersion: master.mkVersion
        },
        token,
        password
      )
    } catch (error) {
      if (isMasterVersionConflictError(error)) {
        // Параллельный клиент уже создал Master Key. Не заменяем его вслепую.
        await api.keysMaster(token)
        return
      }
      throw error
    }
    myMaster = umk
    await saveMasterSecurely(meId, umk)
  } catch (error) {
    if (error instanceof SecureStorageError) throw error
    /* сеть или отказ сервера — попробуем при следующем входе */
  }
}

// Перевернуть обёртку Master Key под новый пароль. Ключ переписки, открытый ключ и все
// прочие обёртки не трогаются — в этом и была вся цель индирекции.
export async function rewrapMasterForNewPassword(newPassword: string): Promise<string | null> {
  if (!myMaster) return null
  return wrapMasterKey(myMaster, newPassword)
}

// --- код восстановления ---
//
// Второй, независимый от пароля способ открыть тот же приватный ключ. Секрет
// генерируется ЗДЕСЬ, показывается пользователю один раз и на сервер уходит только
// в виде обёртки — сервер его не видел и подобрать не может (≈124 бита).
// Алфавит без визуальных двойников (0/O, 1/l/I) — код диктуют голосом и переписывают
// с бумаги; тот же набор символов используется для гостевых логинов.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const RECOVERY_GROUPS = 5
const RECOVERY_GROUP_LEN = 5

export function generateRecoveryCode(): string {
  const groups: string[] = []
  for (let g = 0; g < RECOVERY_GROUPS; g++) {
    let group = ''
    // getRandomValues, а не Math.random: это ключевой материал.
    const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_GROUP_LEN))
    for (let i = 0; i < RECOVERY_GROUP_LEN; i++) group += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length]
    groups.push(group)
  }
  return groups.join('-')
}

// Ввод прощаем: регистр, пробелы и пропущенные дефисы — код читают с бумаги.
export function normalizeRecoveryCode(raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (clean.length !== RECOVERY_GROUPS * RECOVERY_GROUP_LEN) return ''
  const groups: string[] = []
  for (let i = 0; i < clean.length; i += RECOVERY_GROUP_LEN) groups.push(clean.slice(i, i + RECOVERY_GROUP_LEN))
  return groups.join('-')
}

// Код чаще теряют, чем забывают пароль, поэтому он выдаётся ещё и файлом. Файл человек
// открывает через год, уже не помня, что это, — значит в нём должен быть пояснительный
// текст, а код из такого файла достаётся поиском по образцу, а не чтением целиком.
const RECOVERY_CODE_RE = new RegExp(
  `[${RECOVERY_ALPHABET}]{${RECOVERY_GROUP_LEN}}(?:-[${RECOVERY_ALPHABET}]{${RECOVERY_GROUP_LEN}}){${RECOVERY_GROUPS - 1}}`,
  'i'
)

export function extractRecoveryCode(text: string): string {
  const direct = normalizeRecoveryCode(text)
  if (direct) return direct
  const found = text.match(RECOVERY_CODE_RE)
  return found ? normalizeRecoveryCode(found[0]) : ''
}

// Тело файла с кодом. Здесь же, а не в компоненте: текст обязан пережить любые
// переделки интерфейса — по нему человек будет разбираться в чужой ситуации.
export function recoveryCodeFileContents(code: string, username: string): string {
  return (
    '﻿' + // BOM: файл откроют «Блокнотом» на Windows, без него кириллица развалится
    [
      'Код восстановления аккаунта TarnVeil',
      '',
      `Аккаунт: ${username}`,
      `Создан: ${new Date().toLocaleString('ru-RU')}`,
      '',
      code,
      '',
      'Зачем это нужно:',
      'Личная переписка зашифрована ключом, который закрыт вашим паролем. Если пароль',
      'забыт, а вы заходите с нового устройства, открыть переписку можно только этим кодом.',
      '',
      'Как использовать:',
      'Попросите администратора сбросить пароль, войдите по временному паролю и введите',
      'этот код на экране установки нового пароля — вся прежняя переписка вернётся.',
      '',
      'Храните файл вне приложения: в облаке, в менеджере паролей или на флешке.',
      'Кто получит этот файл — сможет прочитать вашу личную переписку.',
      ''
    ].join('\r\n')
  )
}

// --- запечатывание на ключ восстановления администратора (ECIES над P-256) ---
//
// Формат: base64( [2 байта длины ephPub][ephPub SPKI][12 байт iv][шифротекст pkcs8] ).
// Эфемерная пара одноразовая: её приватная часть нигде не сохраняется, поэтому
// открыть обёртку может только владелец закрытой половины эскроу-ключа.
async function sealBytesToEscrow(payload: ArrayBuffer, escrowPubB64: string): Promise<string> {
  const escrowPub = await importPubB64(escrowPubB64)
  const eph = await generatePair()
  const key = await subtle().deriveKey(
    { name: 'ECDH', public: escrowPub },
    eph.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, payload))
  const ephPub = new Uint8Array(await subtle().exportKey('spki', eph.publicKey))

  const out = new Uint8Array(2 + ephPub.byteLength + 12 + ct.byteLength)
  out[0] = (ephPub.byteLength >> 8) & 0xff
  out[1] = ephPub.byteLength & 0xff
  out.set(ephPub, 2)
  out.set(iv, 2 + ephPub.byteLength)
  out.set(ct, 2 + ephPub.byteLength + 12)
  return b64encode(out.buffer)
}

export async function sealToEscrow(priv: CryptoKey, escrowPubB64: string): Promise<string> {
  return sealBytesToEscrow(await subtle().exportKey('pkcs8', priv), escrowPubB64)
}

// Запечатать на ключ администратора произвольную строку — этим уезжает заранее
// выпущенный код восстановления. Хранить сам код на сервере в открытом виде нельзя:
// украденный дамп базы тогда открывал бы переписку всех сразу.
export async function sealTextToEscrow(text: string, escrowPubB64: string): Promise<string> {
  return sealBytesToEscrow(ab(enc.encode(text)), escrowPubB64)
}

// Обёртки под эскроу и под код восстановления для ТЕКУЩЕГО приватного ключа.
// Вызывается там, где ключ уже есть в памяти: при создании пары и при перешифровке.
export interface KeyBackups {
  escrowEncPrivKey?: string
  recoveryEncPrivKey?: string
  recoveryVerifier?: string
  // Обёртка того же Master Key под новый код восстановления. /keys/backups
  // атомарно заменяет ею старую recovery_code-обёртку.
  recoveryMasterWrapper?: string
  adminRecoveryEncPrivKey?: string
  adminRecoveryCodeSealed?: string
}

async function buildKeyBackups(priv: CryptoKey, recoveryCode?: string | null): Promise<KeyBackups> {
  const backups: KeyBackups = {}
  if (escrowEnabled()) {
    try {
      backups.escrowEncPrivKey = await sealToEscrow(priv, ADMIN_ESCROW_PUBLIC_KEY)
    } catch (error) {
      // Не роняем вход из-за резервной копии: пользователь останется с рабочей
      // перепиской, а обёртка допишется при следующем входе (см. ensureEscrowBackup).
      console.error('Не удалось запечатать ключ на ключ восстановления администратора:', error)
    }
  }
  if (recoveryCode) backups.recoveryEncPrivKey = await wrapPriv(priv, recoveryCode)
  return backups
}

// Досоздание эскроу-обёртки для аккаунтов, заведённых до появления этой возможности
// (и для тех, у кого она не записалась). Вызывать после успешного входа, когда
// приватный ключ уже поднят: другого момента, где он есть в открытом виде, нет.
export async function ensureEscrowBackup(password: string): Promise<void> {
  if (!escrowEnabled() || !myPriv) return
  try {
    const mine = await api.keysMe(token)
    const payload: KeyBackups = {}
    if (!mine.hasEscrowBackup) payload.escrowEncPrivKey = await sealToEscrow(myPriv, ADMIN_ESCROW_PUBLIC_KEY)
    // Заранее выпущенный админский код: обёртка ключа под ним + сам код, запечатанный
    // на ключ администратора. Так код существует с первого дня и показывается в админке
    // готовым — а сервер по-прежнему не видел его в открытом виде.
    if (!mine.hasAdminRecoveryCode) {
      const code = generateRecoveryCode()
      payload.adminRecoveryEncPrivKey = await wrapPriv(myPriv, code)
      payload.adminRecoveryCodeSealed = await sealTextToEscrow(code, ADMIN_ESCROW_PUBLIC_KEY)
    }
    if (Object.keys(payload).length === 0) return
    await api.keysBackups(payload, token, password)
  } catch {
    /* сеть или отказ сервера — попробуем при следующем входе */
  }
}

// Завести (или перевыпустить) код восстановления. Возвращает код для показа —
// повторно его получить нельзя, на сервер уходит только обёртка.
export async function createRecoveryCode(password: string): Promise<string> {
  await ensureLoaded()
  if (!myPriv) throw new Error('Ключ переписки на этом устройстве недоступен — войдите заново с паролем')
  const code = generateRecoveryCode()
  const backups: KeyBackups = {
    recoveryEncPrivKey: await wrapPriv(myPriv, code),
    recoveryVerifier: await deriveRecoveryVerifier(code)
  }
  // Master Key может ещё не существовать при первичном bootstrap. В этом случае
  // ensureMasterKey добавит recovery_code-обёртку тем же кодом после создания MK.
  if (myMaster) backups.recoveryMasterWrapper = await wrapMasterKey(myMaster, code)
  await api.keysBackups(backups, token, password)
  return code
}

// Восстановление по коду: открывает серверную обёртку и делает этот ключ текущим.
// После успеха вызывающий обязан перешифровать ключ новым паролем.
export async function recoverWithCode(rawCode: string): Promise<void> {
  const code = normalizeRecoveryCode(rawCode)
  if (!code) throw new Error('Код восстановления введён не полностью')
  const mine = await api.keysMe(token)
  // Обёрток может быть две: своя (созданная пользователем) и выданная администратором
  // из эскроу-копии. Пользователь не обязан знать, какая у него в руках, — пробуем обе.
  const wrappers = [mine.recoveryEncPrivKey, mine.adminRecoveryEncPrivKey].filter(
    (w): w is string => !!w
  )
  if (!wrappers.length) throw new Error('Для этого аккаунта код восстановления не заводился')
  let recovered: CryptoKey | null = null
  for (const wrapper of wrappers) {
    try {
      recovered = await unwrapPriv(wrapper, code)
      break
    } catch {
      /* не эта обёртка — пробуем следующую */
    }
  }
  if (!recovered) {
    throw new Error('Код не подошёл. Проверьте символы и попробуйте ещё раз')
  }
  // Обёртку мог сделать прежний ключ, если пару успели пересоздать. Тогда код
  // открывает не ту переписку, и молча подменять им текущий ключ нельзя.
  if (mine.pubKey && !(await publicKeyMatchesPrivate(recovered, mine.pubKey))) {
    throw new Error('Этот код от прежнего ключа переписки и текущую историю не откроет')
  }
  myPriv = recovered
  myPubB64 = mine.pubKey ?? null
  sharedCache.clear()
  await saveKeySecurely(meId, recovered)
  await syncNativeKey()
}

// --- сторона администратора ---
//
// Распечатать эскроу-копию чужого приватного ключа и сразу закрыть её выданным
// временным паролём. Выполняется ТОЛЬКО в браузере администратора: закрытая
// половина эскроу-ключа вводится им вручную и на сервер не уходит. Модульное
// состояние (myPriv и кэши) не трогаем — это чужой ключ, не наш.
async function openSealedFromEscrow(escrowPrivPkcs8B64: string, sealedB64: string): Promise<ArrayBuffer> {
  let escrowPriv: CryptoKey
  try {
    escrowPriv = await subtle().importKey(
      'pkcs8',
      ab(b64decode(escrowPrivPkcs8B64.trim())),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveKey']
    )
  } catch {
    throw new Error('Это не похоже на ключ восстановления администратора')
  }

  const raw = b64decode(sealedB64)
  const ephLen = (raw[0] << 8) | raw[1]
  if (ephLen <= 0 || raw.length < 2 + ephLen + 12 + 1) throw new Error('Резервная копия ключа повреждена')
  const ephPub = await importPubB64(b64encode(ab(raw.subarray(2, 2 + ephLen))))
  const iv = raw.subarray(2 + ephLen, 2 + ephLen + 12)
  const ct = raw.subarray(2 + ephLen + 12)

  const key = await subtle().deriveKey(
    { name: 'ECDH', public: ephPub },
    escrowPriv,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  )
  try {
    return await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
  } catch {
    throw new Error('Ключ восстановления не подходит к этой резервной копии')
  }
}

export async function rewrapEscrowedKey(
  escrowPrivPkcs8B64: string,
  sealedB64: string,
  temporaryPassword: string
): Promise<string> {
  const pkcs8 = await openSealedFromEscrow(escrowPrivPkcs8B64, sealedB64)
  const userPriv = await subtle().importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveKey',
    'deriveBits'
  ])
  return wrapPriv(userPriv, temporaryPassword)
}

// Прочитать заранее выпущенный код восстановления. Выполняется ТОЛЬКО в браузере
// администратора: сервер этот код никогда не видел в открытом виде.
export async function readSealedRecoveryCode(
  escrowPrivPkcs8B64: string,
  sealedB64: string
): Promise<string> {
  const code = dec.decode(await openSealedFromEscrow(escrowPrivPkcs8B64, sealedB64))
  const normalized = normalizeRecoveryCode(code)
  if (!normalized) throw new Error('В копии оказался не код восстановления')
  return normalized
}

// Выдать пользователю одноразовый код восстановления из эскроу-копии.
//
// Зачем отдельно от rewrapEscrowedKey: та привязана к сбросу пароля — перешифровывает
// ключ временным паролём и работает лишь в узком окне, пока человек не сменил пароль.
// Здесь же получается самостоятельный код, который можно передать когда угодно и
// сколько угодно раз: пользователь введёт его на экране восстановления, и дальше
// сработает обычный recoverWithCode. Пароль пользователя знать не нужно.
export interface IssuedRecovery {
  code: string
  recoveryEncPrivKey: string
  // Тот же код, запечатанный на ключ администратора. Уезжает вместе с обёрткой:
  // разойдясь, эта пара заставит админку показать прежний код как рабочий.
  adminRecoveryCodeSealed: string
  // Отпечаток того же кода: по нему сервер пустит человека через «Забыли пароль?».
  // Сам код на сервер по-прежнему не уходит — он открывает переписку.
  recoveryVerifier: string
}

export async function issueRecoveryFromEscrow(
  escrowPrivPkcs8B64: string,
  sealedB64: string
): Promise<IssuedRecovery> {
  const code = generateRecoveryCode()
  return {
    code,
    recoveryEncPrivKey: await rewrapEscrowedKey(escrowPrivPkcs8B64, sealedB64, code),
    adminRecoveryCodeSealed: await sealTextToEscrow(code, ADMIN_ESCROW_PUBLIC_KEY),
    recoveryVerifier: await deriveRecoveryVerifier(code)
  }
}

// Открытый ключ собеседника + его base64, каким его отдал сервер. Base64 хранится,
// чтобы дешёво замечать смену ключа: сравнить строки проще, чем экспортировать CryptoKey.
const peerPubB64Cache = new Map<string, string>()

async function getPeerPub(userId: string): Promise<CryptoKey | null> {
  const cached = peerPubCache.get(userId)
  if (cached) return cached
  try {
    const r = await api.keysOf(userId, token)
    if (!r.pubKey) return null // у собеседника ещё нет ключа
    const pub = await importPubB64(r.pubKey)
    peerPubCache.set(userId, pub)
    peerPubB64Cache.set(userId, r.pubKey)
    return pub
  } catch {
    return null
  }
}

// Сверить закэшированный ключ собеседника с текущим на сервере и сбросить кэш, если
// он сменился.
//
// Без этого вкладка, открытая до ротации ключа у собеседника, продолжает шифровать в
// мёртвый ключ до самой перезагрузки: отправитель видит обычное отправленное сообщение,
// а получатель — «🔒 Не удалось расшифровать», и навсегда. Ошибку тут совершать не надо,
// достаточно открытой вкладки, поэтому проверка идёт ПЕРЕД отправкой.
async function refreshPeerPub(userId: string): Promise<void> {
  const known = peerPubB64Cache.get(userId)
  if (!known) return
  try {
    const r = await api.keysOf(userId, token)
    if (!r.pubKey || r.pubKey === known) return
    peerPubCache.delete(userId)
    peerPubB64Cache.delete(userId)
    sharedCache.delete(userId)
    // Прежний ключ собеседника только что стал архивным — пересобираем и его архив тоже.
    peerRetiredPubCache.delete(userId)
    retiredSharedCache.delete(userId)
  } catch {
    /* сеть молчит — оставляем как есть, отправка не должна падать из-за сверки */
  }
}
// Привязка сообщения к ключу: фингерпринт считается от СЫРЫХ байтов выведенного
// AES-ключа, поэтому одинаков у обеих сторон без знания чужих приватников и
// вычисляется до импорта CryptoKey (ключи неэкстраируемы).
// deriveBits(256) для ECDH→AES-GCM даёт ровно те же 32 байта, что и deriveKey, —
// переход на bits-вывод совместим со всеми ранее зашифрованными сообщениями.
async function keyFingerprint(thread: DmThread, bits: ArrayBuffer): Promise<Uint8Array> {
  const digest = await subtle().digest('SHA-256', ab(enc.encode(`tarnveil-dm-fp:v1|${thread}|${b64encode(bits)}`)))
  return new Uint8Array(digest, 0, KEY_FP_LEN).slice()
}
async function messageAad(thread: DmThread, fp: Uint8Array): Promise<ArrayBuffer> {
  const prefix = enc.encode(`tarnveil-dm:aad:v2|${thread}|`)
  const out = new Uint8Array(prefix.length + fp.length)
  out.set(prefix, 0)
  out.set(fp, prefix.length)
  return out.buffer
}
function sameKeyFingerprint(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

interface SharedBundle {
  key: CryptoKey
  fp: Uint8Array
}
async function getSharedKey(otherUserId: string): Promise<SharedBundle | null> {
  const cached = sharedCache.get(otherUserId)
  if (cached) return cached
  await ensureLoaded()
  if (!myPriv) return null
  const pub = await getPeerPub(otherUserId)
  if (!pub) return null
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, myPriv, 256)
  const key = await subtle().importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const bundle: SharedBundle = { key, fp: await keyFingerprint('main', bits) }
  sharedCache.set(otherUserId, bundle)
  return bundle
}

// --- отставные ключи ---
//
// Пары, снятые с должности при ротации (см. RetiredKey на сервере). Живут только в
// памяти вкладки и только для ЧТЕНИЯ: шифруем всегда текущим ключом, иначе собеседник
// нас не прочитает. Разблокируются отдельным действием — старым паролём или старым
// кодом, — потому что сервер их расшифровать не может по построению.
const retiredPrivs: CryptoKey[] = []
const retiredSharedCache = new Map<string, SharedBundle[]>()

export function retiredKeyCount(): number {
  return retiredPrivs.length
}

// Сколько отставных пар лежит на сервере — чтобы интерфейс знал, есть ли что предлагать.
export async function countRetiredOnServer(): Promise<number> {
  try {
    const { retired } = await api.keysRetired(token)
    return Array.isArray(retired) ? retired.length : 0
  } catch {
    return 0
  }
}

// Попробовать открыть отставные пары секретом (старый пароль или старый код
// восстановления). Возвращает, сколько пар удалось поднять этой попыткой.
export async function unlockRetiredKeys(secret: string): Promise<number> {
  const raw = secret.trim()
  if (!raw) return 0
  const { retired } = await api.keysRetired(token)
  if (!Array.isArray(retired) || retired.length === 0) return 0

  // Код вводят с бумаги, пароль — как есть. Пробуем оба прочтения: пользователю
  // незачем знать, что именно у него в руках.
  const asCode = normalizeRecoveryCode(raw)
  const secrets = asCode && asCode !== raw ? [raw, asCode] : [raw]

  let opened = 0
  for (const entry of retired) {
    const already = await Promise.all(
      retiredPrivs.map((priv) => publicKeyMatchesPrivate(priv, entry.pubKey))
    )
    if (already.some(Boolean)) continue

    const wrappers = [entry.encPrivKey, entry.recoveryEncPrivKey, entry.adminRecoveryEncPrivKey].filter(
      (w): w is string => !!w
    )
    for (const wrapper of wrappers) {
      let unlocked: CryptoKey | null = null
      for (const candidate of secrets) {
        try {
          unlocked = await unwrapPriv(wrapper, candidate)
          break
        } catch {
          /* не этот секрет — пробуем следующий */
        }
      }
      if (!unlocked) continue
      // Обёртка могла быть сделана другой парой — доверяем открытому ключу записи.
      if (!(await publicKeyMatchesPrivate(unlocked, entry.pubKey))) continue
      retiredPrivs.push(unlocked)
      retiredSharedCache.clear()
      opened++
      break
    }
  }
  if (opened > 0) {
    try {
      await saveRetiredKeysSecurely(meId, retiredPrivs)
    } catch (error) {
      if (error instanceof SecureStorageError) throw error
      /* не сохранилось — ключи всё равно работают до перезагрузки */
    }
  }
  return opened
}

// Прежние открытые ключи собеседника: их отдаёт /keys/:userId вместе с текущим.
const peerRetiredPubCache = new Map<string, CryptoKey[]>()

async function getPeerRetiredPubs(userId: string): Promise<CryptoKey[]> {
  const cached = peerRetiredPubCache.get(userId)
  if (cached) return cached
  try {
    const r = await api.keysOf(userId, token)
    const list = Array.isArray(r.retiredPubKeys) ? r.retiredPubKeys : []
    const keys: CryptoKey[] = []
    for (const b64 of list) {
      try {
        keys.push(await importPubB64(b64))
      } catch {
        /* битую запись пропускаем, остальные пробуем */
      }
    }
    peerRetiredPubCache.set(userId, keys)
    return keys
  } catch {
    return []
  }
}

// Все прочие комбинации ключей, которыми могло быть зашифровано сообщение: мои
// приватные (текущий + поднятые отставные) × открытые собеседника (текущий +
// отставные), кроме основной пары — её пробуют раньше.
//
// Обе стороны важны: смена МОЕЙ пары закрывает историю для меня, а смена пары
// СОБЕСЕДНИКА — то, что я ему отправил до неё. Второе и укусило 2026-07-30:
// 65 сообщений оказались зашифрованы на его мёртвые открытые ключи.
async function getFallbackSharedKeys(otherUserId: string): Promise<SharedBundle[]> {
  const cached = retiredSharedCache.get(otherUserId)
  if (cached) return cached

  const currentPub = await getPeerPub(otherUserId)
  const retiredPubs = await getPeerRetiredPubs(otherUserId)
  const privs = [...(myPriv ? [myPriv] : []), ...retiredPrivs]
  const pubs = [...(currentPub ? [currentPub] : []), ...retiredPubs]
  if (privs.length === 0 || pubs.length === 0) return []

  const keys: SharedBundle[] = []
  for (const priv of privs) {
    for (const pub of pubs) {
      if (priv === myPriv && pub === currentPub) continue // уже пробовали
      // deriveBits + импорт вместо deriveKey: нужны сырые байты для фингерпринта v2;
      // сам AES-ключ от этого не меняется (см. keyFingerprint).
      const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, priv, 256)
      const key = await subtle().importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
      keys.push({ key, fp: await keyFingerprint('main', bits) })
    }
  }
  retiredSharedCache.set(otherUserId, keys)
  return keys
}

// ОС-шифрование ключа «в покое»: Electron — safeStorage из preload (DPAPI),
// Tauri — наши Rust-команды с тем же DPAPI (src-tauri/src/secure.rs).
// Зашифрованный блоб в обоих случаях живёт в IndexedDB; в вебе моста нет —
// откатываемся на хранение CryptoKey как есть (браузеру больше нечем шифровать).
export interface SecureStorageBridge {
  isAvailable(): Promise<boolean>
  encrypt(text: string): Promise<string>
  decrypt(text: string): Promise<string>
}

// Экспортирован, чтобы админский ключ восстановления хранился ровно тем же способом,
// что и приватный ключ переписки, — без второй реализации того же моста.
export function secureStorage(): SecureStorageBridge | null {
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

export class SecureStorageError extends Error {
  constructor() {
    super('Не удалось открыть защищённое хранилище устройства. Перезапустите приложение и войдите снова. Ключи не будут сохранены без защиты.')
    this.name = 'SecureStorageError'
  }
}

async function sealForDevice(storage: SecureStorageBridge, plaintext: string): Promise<string> {
  try {
    if (!(await storage.isAvailable())) throw new SecureStorageError()
    const sealed = await storage.encrypt(plaintext)
    if (!sealed) throw new SecureStorageError()
    return sealed
  } catch {
    throw new SecureStorageError()
  }
}

// Сериализовать и зашифровать ключ с помощью ОС-хранилища (если доступно)
// Ключ хранится ОТДЕЛЬНОЙ записью на каждого пользователя.
//
// Раньше запись была одна на весь браузер ('self' / 'self_encrypted'), и вход вторым
// аккаунтом молча затирал ключ первого. Для обычного аккаунта это лечится входом с
// паролем, а для ГОСТЯ — ничем: пароль у него случайный и не показывается, кода
// восстановления у гостей нет. Двое гостей подряд в одном браузере = переписка первого
// не читается никогда, с текстом «войдите заново», выполнить который он не может.
// Воспроизведено: первый гость → ключ его, второй гость → ключ перезаписан, возврат к
// первому → в базе лежит чужой ключ.
const selfPlainKey = (uid: string) => `self:${uid}`
const selfSealedKey = (uid: string) => `self_encrypted:${uid}`
// Записи до перехода на пер-пользовательские ключи. Читаем, если своей ещё нет.
const LEGACY_PLAIN = 'self'
const LEGACY_SEALED = 'self_encrypted'

async function idbDelete(key: string): Promise<void> {
  try {
    const db = await idb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } catch {
    throw new SecureStorageError()
  }
}

async function removePlaintextCopy(uid: string, own: string, legacy: string): Promise<void> {
  await idbDelete(own)
  const stored = await idbGet<{ uid: string }>(legacy)
  if (stored?.uid === uid) await idbDelete(legacy)
}

async function saveKeySecurely(uid: string, privKey: CryptoKey): Promise<void> {
  const storage = secureStorage()
  if (storage) {
    const jwk = await subtle().exportKey('jwk', privKey)
    const encrypted = await sealForDevice(storage, JSON.stringify(jwk))
    await idbSet(selfSealedKey(uid), { uid, encryptedPriv: encrypted })
    await removePlaintextCopy(uid, selfPlainKey(uid), LEGACY_PLAIN)
    return
  }
  await idbSet(selfPlainKey(uid), { uid, priv: privKey })
}

// Master Key храним рядом с приватным ключом и тем же способом. Он не секретнее того,
// что оборачивает, а без сохранения терялся бы на первой же перезагрузке — и тогда
// смена пароля не смогла бы перевернуть его обёртку, оставив её от прежнего пароля.
async function saveMasterSecurely(uid: string, umk: CryptoKey): Promise<void> {
  const raw = b64encode(await subtle().exportKey('raw', umk))
  const storage = secureStorage()
  if (storage) {
    await idbSet(`master_encrypted:${uid}`, { uid, encrypted: await sealForDevice(storage, raw) })
    await removePlaintextCopy(uid, `master:${uid}`, 'master')
    return
  }
  await idbSet(`master:${uid}`, { uid, raw })
}

async function loadMasterSecurely(uid: string): Promise<CryptoKey | null> {
  const storage = secureStorage()
  if (storage) {
    try {
      if (!(await storage.isAvailable())) throw new SecureStorageError()
      {
        const own = await idbGet<{ uid: string; encrypted: string }>(`master_encrypted:${uid}`)
        const legacy = own ? null : await idbGet<{ uid: string; encrypted: string }>('master_encrypted')
        const stored = own || (legacy && legacy.uid === uid ? legacy : null)
        if (stored && stored.encrypted) {
          const key = await importMasterKey(ab(b64decode(await storage.decrypt(stored.encrypted))))
          await saveMasterSecurely(uid, key)
          return key
        }
      }
    } catch {
      throw new SecureStorageError()
    }
  }
  const own = await idbGet<{ uid: string; raw: string }>(`master:${uid}`)
  if (own && own.raw) {
    const key = await importMasterKey(ab(b64decode(own.raw)))
    if (storage) await saveMasterSecurely(uid, key)
    return key
  }
  const plain = await idbGet<{ uid: string; raw: string }>('master')
  if (plain && plain.uid === uid && plain.raw) {
    const key = await importMasterKey(ab(b64decode(plain.raw)))
    await saveMasterSecurely(uid, key)
    return key
  }
  return null
}

// Отставные ключи храним тем же способом, что и текущий: они не секретнее его, а без
// сохранения возможность читать старую переписку жила бы до первой перезагрузки —
// то есть фактически не работала бы.
async function saveRetiredKeysSecurely(uid: string, privs: CryptoKey[]): Promise<void> {
  const jwks = await Promise.all(privs.map((priv) => subtle().exportKey('jwk', priv)))
  const storage = secureStorage()
  if (storage) {
    await idbSet(`retired_encrypted:${uid}`, { uid, encrypted: await sealForDevice(storage, JSON.stringify(jwks)) })
    await removePlaintextCopy(uid, `retired:${uid}`, 'retired')
    return
  }
  await idbSet(`retired:${uid}`, { uid, jwks })
}

async function loadRetiredKeysSecurely(uid: string): Promise<CryptoKey[]> {
  const importAll = (jwks: JsonWebKey[]) =>
    Promise.all(
      jwks.map((jwk) => subtle().importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']))
    )
  const storage = secureStorage()
  if (storage) {
    try {
      if (!(await storage.isAvailable())) throw new SecureStorageError()
      {
        const own = await idbGet<{ uid: string; encrypted: string }>(`retired_encrypted:${uid}`)
        const legacy = own ? null : await idbGet<{ uid: string; encrypted: string }>('retired_encrypted')
        const stored = own || (legacy && legacy.uid === uid ? legacy : null)
        if (stored && stored.encrypted) {
          const keys = await importAll(JSON.parse(await storage.decrypt(stored.encrypted)))
          await saveRetiredKeysSecurely(uid, keys)
          return keys
        }
      }
    } catch {
      throw new SecureStorageError()
    }
  }
  const own = await idbGet<{ uid: string; jwks: JsonWebKey[] }>(`retired:${uid}`)
  if (own && Array.isArray(own.jwks)) {
    const keys = await importAll(own.jwks)
    if (storage) await saveRetiredKeysSecurely(uid, keys)
    return keys
  }
  const plain = await idbGet<{ uid: string; jwks: JsonWebKey[] }>('retired')
  if (plain && plain.uid === uid && Array.isArray(plain.jwks)) {
    const keys = await importAll(plain.jwks)
    await saveRetiredKeysSecurely(uid, keys)
    return keys
  }
  return []
}

// Загрузить и дешифровать ключ
async function loadKeySecurely(uid: string): Promise<CryptoKey | null> {
  const storage = secureStorage()
  if (storage) {
    try {
      if (!(await storage.isAvailable())) throw new SecureStorageError()
      {
        // Своя запись, а если её ещё нет — общая, оставшаяся от прежней схемы.
        const own = await idbGet<{ uid: string; encryptedPriv: string }>(selfSealedKey(uid))
        const legacy = own ? null : await idbGet<{ uid: string; encryptedPriv: string }>(LEGACY_SEALED)
        const stored = own || (legacy && legacy.uid === uid ? legacy : null)
        if (stored && stored.encryptedPriv) {
          const decrypted = await storage.decrypt(stored.encryptedPriv)
          const jwk = JSON.parse(decrypted)
          const key = await subtle().importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
          // Переносим на свою запись сразу: иначе вход другим аккаунтом затрёт общую,
          // и этот ключ пропадёт ровно так же, как раньше.
          // Старый Electron-мост мог записать plaintext под видом encryptedPriv.
          // Повторное шифрование через текущий мост защищает и такие записи.
          await saveKeySecurely(uid, key)
          return key
        }
      }
    } catch {
      throw new SecureStorageError()
    }
  }
  const own = await idbGet<{ uid: string; priv: CryptoKey }>(selfPlainKey(uid))
  if (own && own.priv) {
    if (storage) await saveKeySecurely(uid, own.priv)
    return own.priv
  }
  const legacy = await idbGet<{ uid: string; priv: CryptoKey }>(LEGACY_PLAIN)
  if (legacy && legacy.uid === uid && legacy.priv) {
    await saveKeySecurely(uid, legacy.priv)
    return legacy.priv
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
      try {
        // Master Key поднимаем здесь же: без него смена пароля не смогла бы
        // перевернуть его обёртку, и та осталась бы от прежнего пароля.
        myMaster = await loadMasterSecurely(meId)
      } catch {
        /* нет сохранённого Master Key — заведётся при следующем входе с паролем */
      }
      try {
        // Отставные ключи поднимаются здесь же: иначе после перезагрузки старая
        // переписка снова закрылась бы, хотя человек её уже открыл.
        const retired = await loadRetiredKeysSecurely(meId)
        if (retired.length) {
          retiredPrivs.push(...retired)
          retiredSharedCache.clear()
        }
      } catch {
        /* нет сохранённых отставных ключей — обычное дело */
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
    myMaster = null
    myPubB64 = null
    peerPubCache.clear()
    peerPubB64Cache.clear()
    peerRetiredPubCache.clear()
    sharedCache.clear()
    clearSecretState()
    pendingSecretRecoveryCode = null
    secretLoadPromise = null
    // Отставные ключи — чужие для нового аккаунта: держать их в памяти нельзя.
    retiredPrivs.length = 0
    retiredSharedCache.clear()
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
  // Секретные ключи читаются отдельно: их может не быть, и это нормально.
  // Ошибка native storage не должна становиться unhandled rejection; публичные
  // операторы при этом получают её из loadSecretState и работают fail-closed.
  void ensureSecretLoaded().catch(() => {})
}

// Вызывается из Login сразу после входа — единственное место, где доступен пароль.
// Создаёт пару ключей (если её ещё нет) или расшифровывает приватный ключ паролём.
// После административного сброса серверный бэкап всё ещё закрыт прежним паролем:
// в этом случае сохраняем историю, поднимая совпадающий приватный ключ с устройства.
//
// Возвращает код восстановления, если он был заведён прямо сейчас — вызывающий обязан
// показать его один раз. Заводится он и при регистрации, и при обычном входе тем, у кого
// кода ещё нет: оставлять это необязательным пунктом настроек нельзя — там его не создаёт
// почти никто, и первый же забытый пароль превращается в потерю всей переписки.
export async function bootstrapWithPassword(
  t: string,
  uid: string,
  password: string,
  options: { issueRecoveryCode?: boolean } = {}
): Promise<{ recoveryCode?: string }> {
  activate(t, uid)
  let recoveryCode: string | undefined
  try {
    await ensureLoaded()
    const mine = await api.keysMe(token)
    if (mine.pubKey || mine.encPrivKey) {
      if (!mine.pubKey || !mine.encPrivKey) {
        myPriv = null
        return {}
      }
      myPubB64 = mine.pubKey

      // Сначала Master Key: он открывается паролём независимо от того, менялся ли
      // пароль после последней перешифровки encPrivKey.
      const chain = await openMasterChain(password)
      if (chain) {
        myMaster = chain.umk
        myPriv = chain.priv
        await saveMasterSecurely(meId, chain.umk)
      } else {
        try {
          myPriv = await unwrapPriv(mine.encPrivKey, password)
        } catch {
          const localPrivateKey = myPriv
          if (!localPrivateKey || !(await publicKeyMatchesPrivate(localPrivateKey, mine.pubKey))) {
            myPriv = null
            return {}
          }
          myPriv = localPrivateKey
        }
      }
    } else {
      const pair = await generatePair()
      myPriv = pair.privateKey
      const pubB64 = await exportPubB64(pair.publicKey)
      myPubB64 = pubB64
      const encPriv = await wrapPriv(pair.privateKey, password)
      await api.keysInit(pubB64, encPriv, token, password)
      // Пара родилась только что — это регистрация. Заводим человеку собственный код
      // сразу: он не зависит ни от администратора, ни от эскроу-ключа.
      if (options.issueRecoveryCode) {
        try {
          recoveryCode = await createRecoveryCode(password)
        } catch {
          /* не срослось — код предложим создать в настройках, вход из-за этого не рушим */
        }
      }
    }
    await saveKeySecurely(meId, myPriv)
    await syncNativeKey()
    // Тот же довод, что и для эскроу-копии ниже: аккаунт, заведённый до появления кода,
    // сам его не заведёт — «создайте код в настройках» не делает почти никто, и человек
    // остаётся с единственным путём назад через администратора. Заводим при обычном входе,
    // ровно один раз (дальше на сервере лежит обёртка, и условие больше не сработает).
    if (options.issueRecoveryCode && !recoveryCode && !mine.recoveryEncPrivKey && myPriv) {
      try {
        recoveryCode = await createRecoveryCode(password)
      } catch {
        /* не срослось — покажем при следующем входе, вход из-за этого не рушим */
      }
    }
    // Единственный момент, когда приватный ключ точно есть в открытом виде, —
    // здесь. Досоздаём эскроу-обёртку аккаунтам, заведённым до её появления,
    // иначе восстановление администратором для них никогда не заработает.
    await ensureEscrowBackup(password)
    // И заводим Master Key тем же поводом: у аккаунтов до перехода его нет, а другого
    // момента, когда ключ переписки доступен в открытом виде, не бывает.
    await ensureMasterKey(password, recoveryCode)
  } catch (error) {
    if (error instanceof SecureStorageError) {
      myPriv = null
      myMaster = null
      sharedCache.clear()
      throw error
    }
    /* Ключ не меняем: ForcedPasswordChange либо перешифрует локальную пару,
       либо явно создаст новую, если восстановление идёт на новом устройстве. */
  }
  return { recoveryCode }
}

export interface RewrapResult {
  encPrivKey: string | null
  pubKey?: string | null
  // Новая обёртка Master Key под новым паролём. Когда она есть, смена пароля не
  // касается данных вообще: ключ переписки остаётся тем же и под тем же Master Key.
  umkPassword?: string
  // Обёртка новой пары на ключ восстановления администратора. Едет в том же
  // запросе, что и смена пароля: иначе между двумя запросами мог бы остаться
  // аккаунт с ключом, который уже никто не восстановит.
  escrowEncPrivKey?: string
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
// Что случится с историей при смене пароля — БЕЗ побочных эффектов.
//
// Нужно экрану обязательной смены пароля: он единственный вправе создать новую пару,
// а создание пары необратимо хоронит прежнюю переписку. Прежде чем это допустить, надо
// знать, есть ли ещё путь назад: своя обёртка под кодом, обёртка, выданная
// администратором, или эскроу-копия, из которой администратор код ещё только выдаст.
export interface RewrapOutlook {
  hasHistory: boolean // на сервере уже есть пара — значит, есть что терять
  keepsHistory: boolean // локальный ключ подходит: смена пароля историю не тронет
  canUseCode: boolean // на сервере лежит обёртка, которую откроет код восстановления
  hasEscrowBackup: boolean // администратор может выдать код из своей копии
}

export async function inspectRewrapOutlook(): Promise<RewrapOutlook> {
  await ensureLoaded()
  const mine = await api.keysMe(token)
  return {
    hasHistory: !!(mine.pubKey || mine.encPrivKey),
    // Условие ровно то же, что в prepareRewrapForNewPassword ниже: авторитет — сервер.
    keepsHistory: !!myPriv && (!mine.pubKey || (await publicKeyMatchesPrivate(myPriv, mine.pubKey))),
    canUseCode: !!(mine.recoveryEncPrivKey || mine.adminRecoveryEncPrivKey),
    hasEscrowBackup: !!mine.hasEscrowBackup
  }
}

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
    // encPrivKey перешифровываем и дальше: установленные APK читают только его. Обёртка
    // Master Key едет тем же запросом, когда он есть, — это и есть новый основной путь.
    const umkPassword = await rewrapMasterForNewPassword(newPassword)
    return {
      ...(umkPassword ? { umkPassword } : {}),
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
  // Прежний Master Key закрывал ПРЕЖНИЙ ключ переписки — к новой паре он не относится.
  // Сервер обнулит его в той же транзакции, а вызывающий заведёт новый после смены
  // пароля (см. ensureMasterKey).
  myMaster = null
  const encPriv = await wrapPriv(pair.privateKey, newPassword)
  const backups = await buildKeyBackups(pair.privateKey)
  await saveKeySecurely(meId, myPriv)
  await syncNativeKey()
  return {
    encPrivKey: encPriv,
    pubKey: pubB64,
    ...(backups.escrowEncPrivKey ? { escrowEncPrivKey: backups.escrowEncPrivKey } : {})
  }
}

// Совместимость для старых потоков: новый путь передаёт результат
// prepareRewrapForNewPassword вместе со сменой пароля одной транзакцией на API.
export async function rewrapForNewPassword(newPassword: string, freshToken?: string): Promise<void> {
  if (freshToken) token = freshToken
  const res = await prepareRewrapForNewPassword(newPassword)
  if (!res.encPrivKey) return
  await api.keysRewrap(res.encPrivKey, token, newPassword)
  const privateKey = myPriv
  if (!privateKey) throw new Error('Локальный ключ шифрования недоступен')
  await saveKeySecurely(meId, privateKey)
}

// --- Секретные чаты: отдельная пара ключей без escrow ---
//
// Схема:
//  - у пользователя одна ECDH-пара для секретных чатов, отдельная от основной;
//  - её приватный ключ обёрнут случайным Secret Master Key (SMK, AES-256);
//  - бэкап SMK шифруется ключом, выведенным из отдельного кода восстановления
//    (PBKDF2-SHA256 + AES-GCM). Код и SMK на сервер не попадают;
//  - escrow/admin_code для SMK не создаются: администратор не может открыть
//    секретный чат, даже имея escrow-ключ от основной переписки.
const SECRET_BACKUP_ITERS = 300_000
const secretLocalKey = (uid: string) => `secret_keys:${uid}`
const secretSealedKey = (uid: string) => `secret_keys_encrypted:${uid}`
const secretPendingKey = (uid: string) => `secret_setup_pending:${uid}`

interface PendingSecretSetup {
  uid: string
  pubKey: string
  encPrivKey: string
  backup: { salt: string; iv: string; ciphertext: string; verifier: string }
}

// Код не кладём в pending: в IndexedDB остаётся только то, что нужно для retry
// публикации. В памяти код живёт, пока открыт экран подготовки, и позволяет
// повторному prepare в той же сессии не генерировать новую пару.
let pendingSecretRecoveryCode: string | null = null

function clearSecretState(): void {
  secretPriv = null
  secretSmk = null
  secretPubB64 = null
  secretPeerPubCache.clear()
  secretPeerPubB64Cache.clear()
  secretSharedCache.clear()
}

export class SecretKeyExistsError extends Error {
  constructor() {
    super('Ключ секретных чатов уже создан')
    this.name = 'SecretKeyExistsError'
  }
}

export class SecretKeyRestoreError extends Error {
  constructor(message = 'Не удалось восстановить ключ секретных чатов') {
    super(message)
    this.name = 'SecretKeyRestoreError'
  }
}

export class SecretSetupResumeError extends Error {
  constructor() {
    super('Настройка была подготовлена до перезагрузки. Введите сохранённый код восстановления, чтобы продолжить.')
    this.name = 'SecretSetupResumeError'
  }
}

async function ensureSecretLoaded(): Promise<void> {
  if (!meId || secretPriv) return
  if (secretLoadPromise) return secretLoadPromise
  secretLoadPromise = (async () => {
    const storage = secureStorage()
    if (storage) {
      try {
        if (!(await storage.isAvailable())) throw new SecureStorageError()
        const stored = await idbGet<{ uid: string; encrypted: string }>(secretSealedKey(meId))
        if (stored?.uid === meId && stored.encrypted) {
          const parsed = JSON.parse(await storage.decrypt(stored.encrypted)) as { priv: JsonWebKey; smk: string }
          const priv = await subtle().importKey(
            'jwk',
            parsed.priv,
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveKey', 'deriveBits']
          )
          const smk = await importMasterKey(ab(b64decode(parsed.smk)))
          const pubB64 = await exportPublicFromPrivateB64(priv)
          // Sealed — источник истины. Если предыдущий persist записал его, но
          // упал на удалении plaintext, здесь обязательно повторяем очистку.
          // До успешного delete состояние не публикуем в память.
          await idbDelete(secretLocalKey(meId))
          secretPriv = priv
          secretSmk = smk
          secretPubB64 = pubB64
          return
        }
      } catch {
        // Мост есть, но не работает. Нельзя молча открыть plaintext-копию: это
        // превратило бы отказ DPAPI/Keystore в обычный браузерный режим.
        clearSecretState()
        throw new SecureStorageError()
      }

      // Защищённой записи нет — разрешён только явный перенос старой plaintext
      // записи, оставшейся от версии без native bridge. Если новый перенос не
      // удался, состояние остаётся закрытым, а исходная запись не удаляется.
      const plain = await idbGet<{ uid: string; priv: CryptoKey; smk: string }>(secretLocalKey(meId))
      if (plain?.uid === meId && plain.priv && plain.smk) {
        try {
          const smk = await importMasterKey(ab(b64decode(plain.smk)))
          const pubB64 = await exportPublicFromPrivateB64(plain.priv)
          secretPriv = plain.priv
          secretSmk = smk
          secretPubB64 = pubB64
          await persistSecretState()
          return
        } catch {
          clearSecretState()
          throw new SecureStorageError()
        }
      }
      return
    }

    // В обычном браузере моста нет вообще — только там plaintext допустим.
    const plain = await idbGet<{ uid: string; priv: CryptoKey; smk: string }>(secretLocalKey(meId))
    if (plain?.uid === meId && plain.priv && plain.smk) {
      const smk = await importMasterKey(ab(b64decode(plain.smk)))
      secretPriv = plain.priv
      secretSmk = smk
      secretPubB64 = await exportPublicFromPrivateB64(plain.priv)
    }
  })().finally(() => {
    secretLoadPromise = null
  })
  return secretLoadPromise
}

async function loadSecretState(): Promise<void> {
  await ensureSecretLoaded()
}

async function persistSecretState(): Promise<void> {
  if (!meId || !secretPriv || !secretSmk) return
  const priv = await subtle().exportKey('jwk', secretPriv)
  const smk = b64encode(await subtle().exportKey('raw', secretSmk))
  const storage = secureStorage()
  if (storage) {
    // Наличие моста делает защищённое хранение обязательным. Любая ошибка
    // (availability/encrypt/cleanup) выходит наружу; plaintext не пишется и
    // уже существующая защищённая запись не удаляется.
    const encrypted = await sealForDevice(storage, JSON.stringify({ priv, smk }))
    await idbSet(secretSealedKey(meId), { uid: meId, encrypted })
    await idbDelete(secretLocalKey(meId))
    return
  }
  await idbSet(secretLocalKey(meId), { uid: meId, priv: secretPriv, smk })
  await idbDelete(secretSealedKey(meId))
}

async function deriveSecretBackupKey(code: string, salt: Uint8Array): Promise<CryptoKey> {
  const normalized = normalizeRecoveryCode(code)
  if (!normalized) throw new SecretKeyRestoreError('Неверный формат кода восстановления')
  const base = await subtle().importKey('raw', ab(enc.encode(normalized)), 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: ab(salt), iterations: SECRET_BACKUP_ITERS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// Экспортированы для тестов: сам бэкап не содержит ни кода, ни открытого SMK.
export async function sealSecretMasterKey(
  smkRaw: ArrayBuffer,
  code: string
): Promise<{ salt: string; iv: string; ciphertext: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveSecretBackupKey(code, salt)
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, smkRaw))
  return { salt: b64encode(ab(salt)), iv: b64encode(ab(iv)), ciphertext: b64encode(ab(ct)) }
}

export async function openSecretMasterKey(
  backup: { salt: string; iv: string; ciphertext: string },
  code: string
): Promise<ArrayBuffer> {
  const salt = b64decode(backup.salt)
  const iv = b64decode(backup.iv)
  const ct = b64decode(backup.ciphertext)
  const key = await deriveSecretBackupKey(code, salt)
  return subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, key, ab(ct))
}

// Доказательство владения SMK для перевыпуска бэкапа. Сервер хранит только HMAC:
// по нему нельзя восстановить SMK, но можно отклонить перевыпуск из чужой сессии.
export async function secretBackupVerifier(smkRaw: ArrayBuffer): Promise<string> {
  const key = await subtle().importKey('raw', smkRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await subtle().sign('HMAC', key, ab(enc.encode('tarnveil-secret-backup-verifier-v1')))
  return b64encode(signature)
}

async function getSecretPeerPubB64(peerId: string): Promise<string | null> {
  const cached = secretPeerPubB64Cache.get(peerId)
  if (cached) return cached
  try {
    const res = (await api.keysOf(peerId, token)) as { secretPubKey?: string | null }
    if (!res?.secretPubKey) return null
    await importPubB64(res.secretPubKey)
    secretPeerPubB64Cache.set(peerId, res.secretPubKey)
    return res.secretPubKey
  } catch {
    return null
  }
}

// Зеркало refreshPeerPub для секретного потока: долгоживущая вкладка обязана
// заметить смену secretPubKey собеседника ДО отправки, иначе новые сообщения
// уйдут в мёртвый/подменённый ключ и собеседник не откроет их никогда.
// (Main-поток так же сверялся всегда; секретный — нет, ровно этот разрыв и закрыт.)
async function refreshSecretPeerPub(userId: string): Promise<void> {
  const known = secretPeerPubB64Cache.get(userId)
  if (!known) return
  try {
    const r = (await api.keysOf(userId, token)) as { secretPubKey?: string | null }
    if (!r.secretPubKey || r.secretPubKey === known) return
    secretPeerPubCache.delete(userId)
    secretPeerPubB64Cache.delete(userId)
    secretSharedCache.delete(userId)
  } catch {
    /* сеть молчит — оставляем как есть, отправка не должна падать из-за сверки */
  }
}

async function getSecretPeerPub(peerId: string): Promise<CryptoKey | null> {
  const cached = secretPeerPubCache.get(peerId)
  if (cached) return cached
  const b64 = await getSecretPeerPubB64(peerId)
  if (!b64) return null
  const pub = await importPubB64(b64)
  secretPeerPubCache.set(peerId, pub)
  return pub
}

async function getSecretSharedKey(otherUserId: string): Promise<SharedBundle | null> {
  const cached = secretSharedCache.get(otherUserId)
  if (cached) return cached
  await loadSecretState()
  if (!secretPriv) return null
  const pub = await getSecretPeerPub(otherUserId)
  if (!pub) return null
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, secretPriv, 256)
  const material = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  const keyBits = await subtle().deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: enc.encode('tarnveil-secret-chat-v1')
    },
    material,
    256
  )
  const key = await subtle().importKey('raw', keyBits, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const bundle: SharedBundle = { key, fp: await keyFingerprint('secret', keyBits) }
  secretSharedCache.set(otherUserId, bundle)
  return bundle
}

export function hasLocalSecretKey(): boolean {
  return !!secretPriv
}

// Статус секретного чата для экрана: не настроен, нет локального ключа (нужно
// восстановление), у собеседника нет ключа, всё готово.
export async function secretStatusFor(peerId: string): Promise<SecretKeyStatus> {
  await loadSecretState()
  if (!secretPriv) {
    try {
      const own = await api.keysSecret(token)
      return own.pubKey ? 'no-local-key' : 'not-configured'
    } catch {
      return 'not-configured'
    }
  }
  const key = await getSecretSharedKey(peerId)
  return key ? 'active' : 'peer-not-ready'
}

async function readPendingSecretSetup(uid: string): Promise<PendingSecretSetup | null> {
  const pending = await idbGet<PendingSecretSetup>(secretPendingKey(uid))
  return pending?.uid === uid ? pending : null
}

async function validatePendingSecretSetup(pending: PendingSecretSetup): Promise<void> {
  if (!secretPriv || !secretSmk || !secretPubB64 || secretPubB64 !== pending.pubKey) {
    throw new SecretKeyRestoreError('Локальный ключ не совпадает с подготовленной настройкой')
  }
  try {
    const pendingPriv = await unwrapPrivWithMaster(pending.encPrivKey, secretSmk)
    if (!(await publicKeyMatchesPrivate(pendingPriv, pending.pubKey)) ||
        !(await publicKeyMatchesPrivate(secretPriv, pending.pubKey))) {
      throw new Error('local key mismatch')
    }
  } catch {
    throw new SecretKeyRestoreError('Локальный ключ не совпадает с подготовленной настройкой')
  }
}

function sameSecretMasterKey(left: ArrayBuffer, right: ArrayBuffer): boolean {
  const a = new Uint8Array(left)
  const b = new Uint8Array(right)
  if (a.byteLength !== b.byteLength) return false
  let difference = 0
  for (let i = 0; i < a.byteLength; i++) difference |= a[i] ^ b[i]
  return difference === 0
}

function isSecretKeyExistsError(error: unknown): boolean {
  return !!error && typeof error === 'object' &&
    'data' in error && !!error.data && typeof error.data === 'object' &&
    'code' in error.data && error.data.code === 'secret_key_exists'
}

function secretBackupMatches(
  pending: PendingSecretSetup['backup'],
  server: { salt: string; iv: string; ciphertext: string } | null
): boolean {
  return !!server &&
    server.salt === pending.salt &&
    server.iv === pending.iv &&
    server.ciphertext === pending.ciphertext
}

// Первая фаза настройки: вся криптография и локальное сохранение завершаются до
// сети. Пользователь получает код и может сохранить его ещё до того, как сервер
// узнает о новой паре. Raw recovery code в pending не попадает.
export async function prepareSecretKeys(rawCode?: string): Promise<{ recoveryCode: string }> {
  if (!token || !meId) throw new SecretKeyRestoreError('Нет активной сессии')
  // Дожидаемся фоновой загрузки activate: иначе она могла бы завершиться после
  // генерации и перезаписать свежие secretPriv/secretSmk старым состоянием.
  await ensureSecretLoaded()

  const existing = await readPendingSecretSetup(meId)
  if (existing) {
    await validatePendingSecretSetup(existing)
    if (pendingSecretRecoveryCode) return { recoveryCode: pendingSecretRecoveryCode }
    if (rawCode === undefined) throw new SecretSetupResumeError()
    if (!secretSmk) throw new SecretKeyRestoreError('Локальный ключ не совпадает с подготовленной настройкой')

    // Resume после reload: код не сохранялся в pending, но сохранённый код
    // должен открыть именно тот SMK, который уже лежит в локальном состоянии.
    // До всех проверок ничего не меняем — неверный код оставляет pending и ключи
    // нетронутыми.
    let resumedSmkRaw: ArrayBuffer
    try {
      resumedSmkRaw = await openSecretMasterKey(existing.backup, rawCode)
    } catch {
      throw new SecretKeyRestoreError('Сохранённый код не подходит к подготовленному ключу секретных чатов')
    }
    const localSmkRaw = await subtle().exportKey('raw', secretSmk)
    if (!sameSecretMasterKey(resumedSmkRaw, localSmkRaw)) {
      throw new SecretKeyRestoreError('Сохранённый код открывает другой ключ секретных чатов')
    }
    if (await secretBackupVerifier(localSmkRaw) !== existing.backup.verifier) {
      throw new SecretKeyRestoreError('Подготовленная резервная копия не совпадает с локальным ключом')
    }
    const normalized = normalizeRecoveryCode(rawCode)
    if (!normalized) throw new SecretKeyRestoreError('Сохранённый код не подходит к подготовленному ключу секретных чатов')
    pendingSecretRecoveryCode = normalized
    return { recoveryCode: normalized }
  }

  // Только для действительно новой настройки. Если pending уже есть, сервер мог
  // принять прежнюю публикацию, а сеть сейчас недоступна — retry/resume не
  // должен зависеть от этого read-only запроса.
  const server = await api.keysSecret(token)
  if (server.pubKey) throw new SecretKeyExistsError()

  const pair = await generatePair()
  const smkRaw = crypto.getRandomValues(new Uint8Array(32))
  const smk = await importMasterKey(ab(smkRaw))
  const pubKey = await exportPubB64(pair.publicKey)
  const encPrivKey = await wrapPrivWithMaster(pair.privateKey, smk)
  const recoveryCode = generateRecoveryCode()
  const sealed = await sealSecretMasterKey(ab(smkRaw), recoveryCode)
  const backup = { ...sealed, verifier: await secretBackupVerifier(ab(smkRaw)) }

  secretPriv = pair.privateKey
  secretSmk = smk
  secretPubB64 = pubKey
  clearSecretCaches()
  try {
    // Сначала локальное состояние, затем pending. Ни одного изменяющего сетевого
    // запроса до этих двух записей быть не должно.
    await persistSecretState()
    await idbSet(secretPendingKey(meId), { uid: meId, pubKey, encPrivKey, backup })
    pendingSecretRecoveryCode = recoveryCode
    return { recoveryCode }
  } catch (error) {
    clearSecretState()
    pendingSecretRecoveryCode = null
    throw error
  }
}

function clearSecretCaches(): void {
  secretPeerPubCache.clear()
  secretPeerPubB64Cache.clear()
  secretSharedCache.clear()
}

// Вторая фаза: публикует ровно тот pending, который создала prepare. При любой
// сетевой ошибке pending остаётся, поэтому retry не создаёт новую пару и новый
// код. Потерянный ответ сервера распознаётся по secret_key_exists и сверке всех
// трёх опубликованных полей с pending/local key.
export async function commitSecretKeys(currentPassword: string): Promise<void> {
  if (!token || !meId) throw new SecretKeyRestoreError('Нет активной сессии')
  const pending = await readPendingSecretSetup(meId)
  if (!pending) throw new SecretKeyRestoreError('Нет подготовленного ключа секретных чатов')

  await ensureSecretLoaded()
  await validatePendingSecretSetup(pending)

  try {
    await api.keysSecretInit(pending.pubKey, pending.encPrivKey, pending.backup, token, currentPassword)
  } catch (error) {
    if (!isSecretKeyExistsError(error)) throw error
    const server = await api.keysSecret(token)
    if (server.pubKey !== pending.pubKey ||
        server.encPrivKey !== pending.encPrivKey ||
        !secretBackupMatches(pending.backup, server.backup)) {
      throw new SecretKeyExistsError()
    }
  }

  await idbDelete(secretPendingKey(meId))
  pendingSecretRecoveryCode = null
}

// Совместимость для старых вызывающих: новому UI нужны две отдельные фазы.
export async function setupSecretKeys(currentPassword: string): Promise<{ recoveryCode: string }> {
  const prepared = await prepareSecretKeys()
  await commitSecretKeys(currentPassword)
  return prepared
}

export async function restoreSecretKeys(rawCode: string): Promise<void> {
  if (!token) throw new SecretKeyRestoreError('Нет активной сессии')
  const server = await api.keysSecret(token)
  if (!server.pubKey || !server.encPrivKey || !server.backup) {
    throw new SecretKeyRestoreError('Ключ секретных чатов ещё не создан')
  }
  let smkRaw: ArrayBuffer
  try {
    smkRaw = await openSecretMasterKey(server.backup, rawCode)
  } catch {
    throw new SecretKeyRestoreError('Код не подходит к резервной копии')
  }
  const smk = await importMasterKey(smkRaw)
  let priv: CryptoKey
  try {
    priv = await unwrapPrivWithMaster(server.encPrivKey, smk)
  } catch {
    throw new SecretKeyRestoreError('Не удалось открыть ключ секретных чатов')
  }
  if (!(await publicKeyMatchesPrivate(priv, server.pubKey))) {
    throw new SecretKeyRestoreError('Ключ не совпадает с сохранённым на сервере')
  }
  secretPriv = priv
  secretSmk = smk
  secretPubB64 = server.pubKey
  secretPeerPubCache.clear()
  secretPeerPubB64Cache.clear()
  secretSharedCache.clear()
  await persistSecretState()
  await idbDelete(secretPendingKey(meId))
  pendingSecretRecoveryCode = null
}

// Перевыпуск кода восстановления: SMK тот же, старый код перестаёт работать.
export async function rotateSecretRecoveryCode(): Promise<string> {
  if (!token) throw new SecretKeyRestoreError('Нет активной сессии')
  await loadSecretState()
  if (!secretSmk) throw new SecretKeyRestoreError('Сначала восстановите ключ секретных чатов')
  const raw = await subtle().exportKey('raw', secretSmk)
  const code = generateRecoveryCode()
  const sealed = await sealSecretMasterKey(raw, code)
  const backup = { ...sealed, verifier: await secretBackupVerifier(raw) }
  await api.keysSecretBackup(backup, token)
  return code
}

// Есть ли расшифрованный ключ секретных чатов на этом устройстве. От него зависит,
// доступен ли перевыпуск кода восстановления: бэкап пересобирается из SMK, которого
// без локального ключа на устройстве просто нет.
export async function hasSecretKeysLocally(): Promise<boolean> {
  await loadSecretState()
  return !!secretSmk
}

// Файл с кодом восстановления секретных чатов — тот же, что предлагает модалка
// первичной настройки; общий, чтобы перевыпуск из настроек не расходился с ним.
export function secretRecoveryCodeFileContents(code: string, username: string): string {
  return (
    '\uFEFF' +
    [
      'Ключ восстановления секретных чатов TarnVeil',
      '',
      `Пользователь: ${username}`,
      `Дата: ${new Date().toLocaleString('ru-RU')}`,
      '',
      code,
      '',
      'Этот ключ открывает резервную копию ключей секретных чатов.',
      'Он не даёт доступа к аккаунту и обычной переписке.',
      '',
      'Храните файл отдельно от устройства. Без ключа секретную переписку',
      'на новом устройстве восстановить нельзя — сервер её не открывает.',
      ''
    ].join('\r\n')
  )
}

export function isEncrypted(stored: string): boolean {
  return typeof stored === 'string' && (stored.startsWith(E2E_PREFIX) || stored.startsWith(E2E_V2_PREFIX))
}

// Статус E2E для конкретного собеседника — единая точка правды для индикатора в шапке диалога
// и для решения «шифровать ли вложение» на этапе загрузки файла.
//  - 'unavailable'    — на этом устройстве нет расшифрованного приватного ключа (bootstrap не удался)
//  - 'peer-not-ready' — мой ключ есть, но у собеседника ключа ещё нет (не заходил после релиза E2EE)
//  - 'active'         — общий ключ выводится, можно шифровать
export async function getStatus(
  otherUserId: string,
  thread: DmThread = 'main'
): Promise<'active' | 'peer-not-ready' | 'unavailable'> {
  if (thread === 'secret') {
    await loadSecretState()
    if (!secretPriv) return 'unavailable'
    return (await getSecretSharedKey(otherUserId)) ? 'active' : 'peer-not-ready'
  }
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
export async function safetyCode(otherUserId: string, thread: DmThread = 'main'): Promise<string | null> {
  if (thread === 'secret') {
    await loadSecretState()
    if (!secretPriv || !secretPubB64) return null
    const peerB64 = await getSecretPeerPubB64(otherUserId)
    if (!peerB64) return null
    return safetyCodeFor(secretPubB64, peerB64)
  }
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

// Почему не зашифровали. Разница принципиальна:
//  - 'peer-not-ready' — у СОБЕСЕДНИКА нет ключа (не заходил после релиза E2EE). Ждать
//    нечего, иначе с ним вообще не написаться; отправляем как есть, о чём говорит
//    плашка в шапке диалога.
//  - 'peer-key-unavailable' — ключ собеседника МЫ УЖЕ ВИДЕЛИ (seen-код в localStorage),
//    но сейчас сервер его не отдаёт или сеть молчит. Это не «первый контакт», а
//    возможный downgrade по воле сервера: открытый текст в зашифрованную по факту
//    переписку не выпускаем.
//  - 'no-local-key'   — недоступен МОЙ ключ. Это сломанное состояние устройства, а не
//    свойство собеседника, и отправлять открытым текстом нельзя: человек уверен, что
//    переписка зашифрована, а она ляжет на сервер читаемой.
//  - 'empty'          — шифровать нечего.
export type DmSkipReason = 'peer-not-ready' | 'peer-key-unavailable' | 'no-local-key' | 'empty'

export type DmEncryptResult =
  | { ok: true; encrypted: boolean; content: string; reason?: DmSkipReason }
  | { ok: false } // ключи были у обоих, но сама операция шифрования упала — вызывающий должен спросить пользователя

/** Отправлять ли этот результат наружу. false — когда молчаливая отправка
 *  открытым текстом была бы обманом: недоступен свой ключ либо ключ
 *  собеседника, который мы уже видели (downgrade). */
export function safeToSend(outcome: DmEncryptResult): boolean {
  return !outcome.ok || outcome.encrypted
    || (outcome.reason !== 'no-local-key' && outcome.reason !== 'peer-key-unavailable')
}

// Видели ли мы ключ этого собеседника раньше. Источник правды — seen-код в
// localStorage (его пишет DmPage при первом открытии активного E2EE-диалога,
// формат ключа — E2eeVerifyModal.seenKey): если диалога с шифрованием ещё
// не было, downgrade неотличим от первого контакта, и это честный plaintext.
function seenPeerKeyBefore(otherUserId: string): boolean {
  if (peerPubB64Cache.has(otherUserId)) return true
  if (!meId) return false
  try {
    return localStorage.getItem(`e2eeSeenCode:${meId}:${otherUserId}`) !== null
  } catch {
    return false
  }
}

// Зашифровать текст для собеседника. Отсутствие ключа У СОБЕСЕДНИКА — не ошибка,
// возвращаем как есть с encrypted:false. ok:false — только если ключ есть, но сам subtle.encrypt
// неожиданно упал; это единственный случай, когда молча отправлять как есть нельзя.
export async function encryptDmContent(
  otherUserId: string,
  plaintext: string,
  thread: DmThread = 'main'
): Promise<DmEncryptResult> {
  // Сверка ключа собеседника до шифрования: иначе долгоживущая вкладка отправит
  // сообщение в пару, которую он уже сменил, и прочитать его не сможет никто.
  let bundle: SharedBundle | null
  if (thread === 'secret') {
    await refreshSecretPeerPub(otherUserId)
    bundle = await getSecretSharedKey(otherUserId)
  } else {
    await refreshPeerPub(otherUserId)
    bundle = await getSharedKey(otherUserId)
  }
  if (!plaintext) return { ok: true, encrypted: false, content: plaintext, reason: 'empty' }
  if (!bundle) {
    if (thread === 'secret') {
      await loadSecretState()
      return {
        ok: true,
        encrypted: false,
        content: plaintext,
        reason: secretPriv ? 'peer-not-ready' : 'no-local-key',
      }
    }
    await ensureLoaded()
    if (!myPriv) {
      return { ok: true, encrypted: false, content: plaintext, reason: 'no-local-key' }
    }
    // Ключ собеседника мы уже видели, а сейчас общего ключа нет (сервер не
    // отдаёт ключ или сеть молчит): это downgrade, а не первый контакт.
    if (seenPeerKeyBefore(otherUserId)) {
      return { ok: true, encrypted: false, content: plaintext, reason: 'peer-key-unavailable' }
    }
    return { ok: true, encrypted: false, content: plaintext, reason: 'peer-not-ready' }
  }
  try {
    const iv = crypto.getRandomValues(new Uint8Array(IV_LEN))
    if (e2eeWriteVersion === 2) {
      // iv | fp | ct: фингерпринт в клиротексте говорит получателю, какой именно
      // парой шифровать, а AAD связывает (ключ, поток, блоб) — подмена любого из
      // трёх ломает GCM-тег. Слепой перебор retired-ключей больше не нужен.
      const ct = new Uint8Array(
        await subtle().encrypt(
          { name: 'AES-GCM', iv, additionalData: await messageAad(thread, bundle.fp) },
          bundle.key,
          ab(enc.encode(plaintext))
        )
      )
      const out = new Uint8Array(IV_LEN + KEY_FP_LEN + ct.byteLength)
      out.set(iv, 0)
      out.set(bundle.fp, IV_LEN)
      out.set(ct, IV_LEN + KEY_FP_LEN)
      return { ok: true, encrypted: true, content: E2E_V2_PREFIX + b64encode(out.buffer) }
    }
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, bundle.key, ab(enc.encode(plaintext))))
    const out = new Uint8Array(IV_LEN + ct.byteLength)
    out.set(iv, 0)
    out.set(ct, IV_LEN)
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
async function decryptDmMessage(
  otherUserId: string,
  stored: string,
  thread: DmThread = 'main'
): Promise<DecryptedDm> {
  if (!isEncrypted(stored)) return { text: stored, fileKey: null }
  const bundle = thread === 'secret' ? await getSecretSharedKey(otherUserId) : await getSharedKey(otherUserId)
  if (!bundle) {
    return {
      text: thread === 'secret'
        ? '🔒 Ключ секретных чатов недоступен на этом устройстве'
        : '🔒 Зашифровано — войдите заново, чтобы прочитать',
      fileKey: null
    }
  }

  const unpack = (plain: string): DecryptedDm => {
    try {
      const parsed = JSON.parse(plain)
      if (parsed && typeof parsed.fk === 'string') return { text: parsed.t ?? '', fileKey: parsed.fk }
    } catch {
      /* обычный текст без конверта вложения — оставляем как есть */
    }
    return { text: plain, fileKey: null }
  }

  // --- v2: iv | fp | ct, AAD = контекст ключа + фингерпринт ---
  if (stored.startsWith(E2E_V2_PREFIX)) {
    let raw: Uint8Array
    try {
      raw = b64decode(stored.slice(E2E_V2_PREFIX.length))
    } catch {
      return { text: '🔒 Не удалось расшифровать', fileKey: null }
    }
    if (raw.length < IV_LEN + KEY_FP_LEN + 1) return { text: '🔒 Не удалось расшифровать', fileKey: null }
    const iv = raw.subarray(0, IV_LEN)
    const fp = raw.subarray(IV_LEN, IV_LEN + KEY_FP_LEN)
    const ct = raw.subarray(IV_LEN + KEY_FP_LEN)
    const aad = await messageAad(thread, fp)
    const tryWith = async (candidate: SharedBundle): Promise<DecryptedDm | null> => {
      if (!sameKeyFingerprint(candidate.fp, fp)) return null
      try {
        return unpack(dec.decode(await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv), additionalData: aad }, candidate.key, ab(ct))))
      } catch {
        return null
      }
    }
    const direct = await tryWith(bundle)
    if (direct) return direct
    if (thread === 'main') {
      // Сообщение зашифровано другой (archived) парой: берём её по фингерпринту —
      // без подстановочных GCM-проб, которые старый код делал вслепую.
      for (const candidate of await getFallbackSharedKeys(otherUserId)) {
        const result = await tryWith(candidate)
        if (result) return result
      }
    }
    return { text: '🔒 Ключ этого сообщения недоступен на этом устройстве', fileKey: null }
  }

  // --- v1 (legacy): iv | ct, без AAD — переписки до смены формата ---
  let raw: Uint8Array
  try {
    raw = b64decode(stored.slice(E2E_PREFIX.length))
  } catch {
    return { text: '🔒 Не удалось расшифровать', fileKey: null }
  }
  const iv = raw.subarray(0, 12)
  const ct = raw.subarray(12)

  // Быстрый путь — текущая пара. Отставные комбинации считаем только если он не сошёлся:
  // они требуют лишнего запроса за архивными ключами собеседника, и платить им за каждое
  // обычное сообщение незачем.
  try {
    return unpack(dec.decode(await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, bundle.key, ab(ct))))
  } catch {
    /* сообщение зашифровано не текущей парой — пробуем архив ниже */
  }

  for (const candidate of thread === 'main' ? await getFallbackSharedKeys(otherUserId) : []) {
    try {
      return unpack(dec.decode(await subtle().decrypt({ name: 'AES-GCM', iv: ab(iv) }, candidate.key, ab(ct))))
    } catch {
      continue
    }
  }
  return { text: '🔒 Не удалось расшифровать', fileKey: null }
}

// Расшифровать сохранённый текст. Без префикса e2e — возвращаем как есть (старое/нешифрованное).
export async function decryptDmContent(
  otherUserId: string,
  stored: string,
  thread: DmThread = 'main'
): Promise<string> {
  return (await decryptDmMessage(otherUserId, stored, thread)).text
}

// Расшифровать список сообщений ОДНОГО диалога (все с собеседником otherUserId), включая
// короткую цитату исходного сообщения у reply. fileKey (если есть) — ключ вложения этого сообщения.
// encrypted — было ли сообщение сквозным шифроблобом: по нему UI решает, можно ли запрашивать
// превью ссылок (URL из E2EE-сообщения серверу отдавать нельзя).
export async function decryptList<T extends { content: string; replyTo?: { content: string } | null }>(
  otherUserId: string,
  list: T[],
  thread: DmThread = 'main'
): Promise<(T & { fileKey?: string | null; encrypted: boolean })[]> {
  return Promise.all(
    list.map(async (m) => {
      const encrypted = isEncrypted(m.content)
      let content = m.content
      let fileKey: string | null = null
      if (encrypted) {
        const decoded = await decryptDmMessage(otherUserId, m.content, thread)
        content = decoded.text
        fileKey = decoded.fileKey
      }
      const replyTo = m.replyTo
        ? {
            ...m.replyTo,
            content: isEncrypted(m.replyTo.content)
              ? await decryptDmContent(otherUserId, m.replyTo.content, thread)
              : m.replyTo.content,
          }
        : m.replyTo
      return { ...m, content, replyTo, fileKey, encrypted }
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
