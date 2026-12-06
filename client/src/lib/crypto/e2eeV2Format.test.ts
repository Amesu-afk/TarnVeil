import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Регрессия аудита 2026-11-29 (M2): формат e2e:v2 = iv | keyFingerprint(4) | ct+tag,
// где fp = первые 4 байта SHA-256 от «tarnveil-dm-fp:v1|<thread>|<b64(сырых байтов AES-ключа)>»,
// а AAD = «tarnveil-dm:aad:v2|<thread>|» + fp. Тест проверяет не только круговой обход
// внутри модуля, но и НЕЗАВИСИМОЕ воспроизведение той же схемы на стороне получателя —
// это спека, которую обязан уметь повторить Android (E2ECodec) без доступа к внутренностям.

const network = vi.hoisted(() => ({
  keysMe: vi.fn(),
  keysInit: vi.fn(),
  keysBackups: vi.fn(),
  keysMaster: vi.fn(),
  keysMasterSave: vi.fn(),
  keysRetired: vi.fn(),
  keysRewrap: vi.fn(),
  keysOf: vi.fn(),
}))
vi.mock('../net/api', () => ({ api: network }))
vi.mock('./escrowKey', () => ({ escrowEnabled: () => false, ADMIN_ESCROW_PUBLIC_KEY: '' }))
vi.mock('../platform/nativeNotifications', () => ({ syncNativeNotificationSession: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../net/sessionToken', () => ({ currentToken: (t: string) => t, onTokenRenewed: vi.fn() }))
vi.mock('../platform/platform', () => ({ IS_TAURI: false }))

const records = new Map<string, unknown>()
function fakeDatabase() {
  const request = (result: unknown) => {
    const r = { result, onsuccess: null as (() => void) | null, onerror: null }
    queueMicrotask(() => r.onsuccess?.())
    return r
  }
  const db = {
    transaction: () => {
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          get: (key: string) => request(records.get(key)),
          put: (value: unknown, key: string) => {
            records.set(key, value)
            queueMicrotask(() => tx.oncomplete?.())
          },
          delete: (key: string) => {
            records.delete(key)
            queueMicrotask(() => tx.oncomplete?.())
          },
        }),
      }
      return tx
    },
  }
  vi.stubGlobal('indexedDB', { open: () => request(db) })
}

const b64 = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}
const unb64 = (value: string): Uint8Array => {
  const s = atob(value)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
const PASSWORD = 'Current-Password!'

async function generatePair() {
  return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as Promise<CryptoKeyPair>
}
async function spkiB64(pub: CryptoKey): Promise<string> {
  return b64(await crypto.subtle.exportKey('spki', pub))
}
async function importPublic(b64pub: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', unb64(b64pub).buffer as ArrayBuffer, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
}

let alice: CryptoKeyPair
let bob: CryptoKeyPair

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  records.clear()
  fakeDatabase()
  vi.stubGlobal('window', {})
  alice = await generatePair()
  bob = await generatePair()
  const bobPub = await spkiB64(bob.publicKey)
  network.keysMe.mockResolvedValue({
    pubKey: null,
    encPrivKey: null,
    recoveryEncPrivKey: null,
    hasEscrowBackup: false,
    hasAdminRecoveryCode: true,
  })
  network.keysInit.mockResolvedValue({})
  network.keysBackups.mockResolvedValue({})
  network.keysMaster.mockResolvedValue({ mkVersion: 0, mkEncPrivKey: null, pubKey: null, wrappers: [], hasEscrowWrapper: false })
  network.keysMasterSave.mockResolvedValue({})
  network.keysRetired.mockResolvedValue({ retired: [] })
  network.keysRewrap.mockResolvedValue({})
  network.keysOf.mockResolvedValue({ pubKey: bobPub, secretPubKey: null, retiredPubKeys: [] })
})
afterEach(() => vi.unstubAllGlobals())

async function bootstrappedE2ee() {
  const e2ee = await import('./e2ee')
  // Подсовываем модулю КОНКРЕТНУ пару Алисы (wrapPriv — экспортированный production-кодер
  // обёрток): иначе тест не знает, каким ключом шифрует модуль, и «сторона Боба»
  // не сможет восстановить спеку.
  const alicePub = await spkiB64(alice.publicKey)
  const encPriv = await e2ee.wrapPriv(alice.privateKey, PASSWORD)
  network.keysMe.mockResolvedValue({
    pubKey: alicePub,
    encPrivKey: encPriv,
    recoveryEncPrivKey: null,
    adminRecoveryEncPrivKey: null,
    hasEscrowBackup: false,
    hasAdminRecoveryCode: true,
  })
  await e2ee.bootstrapWithPassword('token', 'alice', PASSWORD)
  return e2ee
}

// Независимая ( сторона Боба ) реализация спеки v2: тот же ECDH-секрет, тот же fp, тот же AAD.
async function bobDecryptsV2(stored: string, expected: string): Promise<void> {
  expect(stored.startsWith('e2e:v2:')).toBe(true)
  const raw = unb64(stored.slice('e2e:v2:'.length))
  const iv = raw.subarray(0, 12)
  const fp = raw.subarray(12, 16)
  const ct = raw.subarray(16)

  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPublic(await spkiB64(alice.publicKey)) }, bob.privateKey, 256)
  const fpExpected = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`tarnveil-dm-fp:v1|main|${b64(bits)}`))).slice(0, 4)
  // Фингерпринт в блобе обязан совпасть с тем, что Боб вывел сам, — иначе у получателей
  // не будет детерминированного способа выбрать ключ.
  expect(Array.from(fp)).toEqual(Array.from(fpExpected))

  const aadPrefix = new TextEncoder().encode('tarnveil-dm:aad:v2|main|')
  const aad = new Uint8Array(aadPrefix.length + fp.length)
  aad.set(aadPrefix, 0)
  aad.set(fp, aadPrefix.length)
  const key = await crypto.subtle.importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer,
      additionalData: aad.buffer.slice(aad.byteOffset, aad.byteOffset + aad.byteLength) as ArrayBuffer,
    },
    key,
    ct.buffer.slice(ct.byteOffset, ct.byteOffset + ct.byteLength) as ArrayBuffer
  )
  expect(new TextDecoder().decode(plain)).toBe(expected)
}

describe('формат e2e:v2 — привязка сообщения к ключу', () => {
  it('писатель по умолчанию пишет v2 (все оболочки дерева его читают)', async () => {
    const e2ee = await bootstrappedE2ee()
    expect(e2ee.getE2eeWriteVersion()).toBe(2)
    const result = await e2ee.encryptDmContent('bob', 'привет')
    expect(result.ok && result.encrypted && (result as { content: string }).content.startsWith('e2e:v2:')).toBe(true)
  })

  it('v2 шифрует, модуль сам себя читает, а Боб воспроизводит спеку независимо', async () => {
    const e2ee = await bootstrappedE2ee()
    e2ee.setE2eeWriteVersion(2)
    const result = await e2ee.encryptDmContent('bob', 'привет, в2')
    expect(result.ok && result.encrypted).toBe(true)
    const stored = (result as { content: string }).content
    expect(stored.startsWith('e2e:v2:')).toBe(true)

    await bobDecryptsV2(stored, 'привет, в2')

    const opened = await e2ee.decryptDmContent('bob', stored)
    expect(opened).toBe('привет, в2')
  })

  it('подделка фингерпринта не расшифруется вслепую — отказ, а не мусор', async () => {
    const e2ee = await bootstrappedE2ee()
    e2ee.setE2eeWriteVersion(2)
    const stored = (await e2ee.encryptDmContent('bob', 'секрет')) as { content: string }

    const raw = unb64(stored.content.slice('e2e:v2:'.length))
    raw[12] ^= 0xff // портим fp: блока с таким ключом не существует
    const tampered = 'e2e:v2:' + b64(raw.buffer as ArrayBuffer)

    const opened = await e2ee.decryptDmContent('bob', tampered)
    expect(opened.startsWith('🔒')).toBe(true)
  })

  it('v1-сообщения по-прежнему читаются тем же кодом', async () => {
    const e2ee = await bootstrappedE2ee()
    e2ee.setE2eeWriteVersion(1)
    const legacy = (await e2ee.encryptDmContent('bob', 'старое')) as { content: string }
    expect(legacy.content.startsWith('e2e:v1:')).toBe(true)
    expect(await e2ee.decryptDmContent('bob', legacy.content)).toBe('старое')
  })
})
