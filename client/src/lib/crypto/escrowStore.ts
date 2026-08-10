import { secureStorage } from './e2ee'

// Хранение админского ключа восстановления НА УСТРОЙСТВЕ.
//
// Это мастер-ключ: он открывает личную переписку любого пользователя. Поэтому:
//  • сохраняем только там, где оболочка умеет шифровать средствами ОС — Electron
//    (safeStorage/DPAPI) и Tauri (свои Rust-команды). В обычном вебе такого моста
//    нет, и класть ключ в IndexedDB открытым текстом мы не станем: там он останется
//    только в памяти вкладки до перезагрузки;
//  • храним отдельно от ключа переписки (своя база), чтобы очистка одного никогда
//    не задевала другое и чтобы случайно не перепутать их назначение.
const IDB_NAME = 'tarnveil-escrow'
const IDB_STORE = 'admin'
const KEY = 'escrowPrivateKey'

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

async function idbPut(key: string, value: unknown): Promise<void> {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

async function idbDelete(key: string): Promise<void> {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

// Умеет ли эта оболочка шифровать хранимое средствами ОС. Если нет — предлагать
// «запомнить» нельзя, и интерфейс обязан честно об этом сказать.
export async function escrowStoreAvailable(): Promise<boolean> {
  const storage = secureStorage()
  if (!storage) return false
  try {
    return await storage.isAvailable()
  } catch {
    return false
  }
}

export async function saveEscrowKey(privateKeyPkcs8B64: string): Promise<boolean> {
  const storage = secureStorage()
  if (!storage) return false
  try {
    if (!(await storage.isAvailable())) return false
    await idbPut(KEY, await storage.encrypt(privateKeyPkcs8B64.trim()))
    return true
  } catch (error) {
    console.error('Не удалось сохранить ключ восстановления на устройстве:', error)
    return false
  }
}

export async function loadEscrowKey(): Promise<string | null> {
  const storage = secureStorage()
  if (!storage) return null
  try {
    if (!(await storage.isAvailable())) return null
    const stored = await idbGet<string>(KEY)
    if (!stored) return null
    return (await storage.decrypt(stored)).trim() || null
  } catch (error) {
    // Профиль ОС сменился или блоб повреждён — ключ просто просим заново.
    console.error('Не удалось прочитать сохранённый ключ восстановления:', error)
    return null
  }
}

export async function forgetEscrowKey(): Promise<void> {
  try {
    await idbDelete(KEY)
  } catch {
    /* нечего забывать */
  }
}
