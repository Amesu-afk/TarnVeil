import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({
  keysMe: vi.fn(), keysInit: vi.fn(), keysMaster: vi.fn(), keysMasterSave: vi.fn(), keysRetired: vi.fn(),
  keysSecret: vi.fn(), keysSecretInit: vi.fn(),
}))
vi.mock('../net/api', () => ({ api: network }))
vi.mock('./escrowKey', () => ({ escrowEnabled: () => false, ADMIN_ESCROW_PUBLIC_KEY: '' }))
vi.mock('../platform/nativeNotifications', () => ({ syncNativeNotificationSession: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../net/sessionToken', () => ({ currentToken: (t: string) => t, onTokenRenewed: vi.fn() }))
vi.mock('../platform/platform', () => ({ IS_TAURI: false }))

const records = new Map<string, unknown>()
const PASSWORD = 'Audit-Test!'
let deleteFailure: ((key: string) => boolean) | null = null
function fakeDatabase() {
  const request = (result: unknown) => {
    const r = { result, onsuccess: null as (() => void) | null, onerror: null }
    queueMicrotask(() => r.onsuccess?.())
    return r
  }
  const db = {
    transaction: () => {
      const tx = {
        oncomplete: null as (() => void) | null, onerror: null,
        objectStore: () => ({
          get: (key: string) => request(records.get(key)),
          put: (value: unknown, key: string) => { records.set(key, value); queueMicrotask(() => tx.oncomplete?.()) },
          delete: (key: string) => {
            if (deleteFailure?.(key)) throw new Error('cleanup failure')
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

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  records.clear()
  deleteFailure = null
  fakeDatabase()
  vi.stubGlobal('window', {})
  network.keysMe.mockResolvedValue({ pubKey: null, encPrivKey: null })
  network.keysInit.mockResolvedValue({})
  network.keysMaster.mockResolvedValue({ mkVersion: 0, wrappers: [] })
  network.keysMasterSave.mockResolvedValue({})
  network.keysSecret.mockResolvedValue({ pubKey: null, encPrivKey: null, keyVersion: 0, backup: null })
  network.keysSecretInit.mockResolvedValue({ ok: true, keyVersion: 1 })
})
afterEach(() => vi.unstubAllGlobals())

async function sealedAndPlainSecretRecords() {
  const browser = await import('./e2ee')
  browser.configure('token', 'alice')
  await browser.setupSecretKeys(PASSWORD)
  const plain = records.get('secret_keys:alice') as { uid: string; priv: CryptoKey; smk: string }
  const sealed = {
    uid: 'alice',
    encrypted: `sealed:${JSON.stringify({ priv: await crypto.subtle.exportKey('jwk', plain.priv), smk: plain.smk })}`,
  }
  records.set('secret_keys_encrypted:alice', sealed)
  return { plain, sealed }
}

describe('отказ native storage в полном пути E2EE', () => {
  it.each(['unavailable', 'availability-error', 'encrypt-error', 'empty-ciphertext'])('не пишет plaintext при %s', async mode => {
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => { if (mode === 'availability-error') throw new Error('native'); return mode !== 'unavailable' },
      encrypt: async () => { if (mode === 'encrypt-error') throw new Error('native'); return '' },
    } })
    const e2ee = await import('./e2ee')
    await expect(e2ee.bootstrapWithPassword('token', 'alice', 'Audit-Test!')).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.has('self:alice')).toBe(false)
    expect(records.has('master:alice')).toBe(false)
    expect(records.has('retired:alice')).toBe(false)
    await expect(e2ee.getStatus('bob')).resolves.toBe('unavailable')
  })

  it('не записывает master key открыто, если encrypt отказал после сохранения приватного ключа', async () => {
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => { if (!text.startsWith('{')) throw new Error('master failure'); return 'sealed-private' },
    } })
    const e2ee = await import('./e2ee')
    await expect(e2ee.bootstrapWithPassword('token', 'alice', 'Audit-Test!')).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.has('self_encrypted:alice')).toBe(true)
    expect(records.has('self:alice')).toBe(false)
    expect(records.has('master:alice')).toBe(false)
  })

  it('сохраняет ключи обычного браузера без native bridge', async () => {
    const e2ee = await import('./e2ee')
    await e2ee.bootstrapWithPassword('token', 'alice', 'Audit-Test!')
    expect(records.has('self:alice')).toBe(true)
    expect(records.has('master:alice')).toBe(true)
  })

  it('не затирает защищённый ключ, если native decrypt отказал', async () => {
    const original = { uid: 'alice', encryptedPriv: 'existing-protected-key' }
    records.set('self_encrypted:alice', original)
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async () => { throw new Error('native failure') },
      decrypt: async () => { throw new Error('native failure') },
    } })
    const e2ee = await import('./e2ee')
    await expect(e2ee.bootstrapWithPassword('token', 'alice', 'Audit-Test!')).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.get('self_encrypted:alice')).toEqual(original)
    expect(records.has('self:alice')).toBe(false)
    expect(records.has('master:alice')).toBe(false)
  })

  it('сохраняет защищённые записи и переносит старые браузерные ключи без смены пары', async () => {
    const e2ee = await import('./e2ee')
    await e2ee.bootstrapWithPassword('token', 'alice', 'Audit-Test!')
    const original = records.get('self:alice') as { priv: CryptoKey }
    const jwk = await crypto.subtle.exportKey('jwk', original.priv)
    // Новый модуль имитирует перезагрузку уже обновлённого desktop-клиента.
    vi.stubGlobal('window', { electronSafeStorage: { isAvailable: async () => true, encrypt: async (text: string) => `sealed:${text}` } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.activate('token', 'alice')
    await expect(desktop.getStatus('bob')).resolves.not.toBe('unavailable')
    const stored = records.get('self_encrypted:alice') as { encryptedPriv: string }
    expect(JSON.parse(stored.encryptedPriv.slice(7))).toEqual(jwk)
    expect(records.has('self:alice')).toBe(false)
    expect(records.has('master:alice')).toBe(false)
    expect(records.has('master_encrypted:alice')).toBe(true)
  })

  it('перешифровывает старые plaintext-блобы в encrypted-записях без потери ключей', async () => {
    const browser = await import('./e2ee')
    await browser.bootstrapWithPassword('token', 'alice', 'Audit-Test!')
    const plain = records.get('self:alice') as { priv: CryptoKey }
    const jwk = await crypto.subtle.exportKey('jwk', plain.priv)
    const master = records.get('master:alice') as { raw: string }
    records.set('self_encrypted:alice', { uid: 'alice', encryptedPriv: JSON.stringify(jwk) })
    records.set('master_encrypted:alice', { uid: 'alice', encrypted: master.raw })
    records.set('retired_encrypted:alice', { uid: 'alice', encrypted: JSON.stringify([jwk]) })
    records.delete('self:alice')
    records.delete('master:alice')
    // Совместимость Electron-моста со старыми plaintext-блобами.
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      decrypt: async (value: string) => value,
      encrypt: async (value: string) => `protected:${value}`,
    } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.activate('token', 'alice')
    await expect(desktop.getStatus('bob')).resolves.not.toBe('unavailable')
    expect((records.get('self_encrypted:alice') as { encryptedPriv: string }).encryptedPriv).toBe(`protected:${JSON.stringify(jwk)}`)
    expect((records.get('master_encrypted:alice') as { encrypted: string }).encrypted).toBe(`protected:${master.raw}`)
    expect((records.get('retired_encrypted:alice') as { encrypted: string }).encrypted).toBe(`protected:${JSON.stringify([{ ...jwk, key_ops: ['deriveKey'] }])}`)
  })

  it.each(['unavailable', 'availability-error', 'encrypt-error', 'empty-ciphertext'])(
    'не пишет secret keys в plaintext и не удаляет защищённую запись при %s',
    async mode => {
      const original = { uid: 'alice', encrypted: 'existing-protected-secret-key' }
      records.set('secret_keys_encrypted:alice', original)
      vi.stubGlobal('window', { electronSafeStorage: {
        isAvailable: async () => { if (mode === 'availability-error') throw new Error('native'); return mode !== 'unavailable' },
        encrypt: async () => { if (mode === 'encrypt-error') throw new Error('native'); return '' },
        decrypt: async () => { throw new Error('native failure') },
      } })
      const e2ee = await import('./e2ee')
      e2ee.configure('token', 'alice')

      await expect(e2ee.prepareSecretKeys()).rejects.toThrow(e2ee.SecureStorageError)
      expect(records.has('secret_keys:alice')).toBe(false)
      expect(records.get('secret_keys_encrypted:alice')).toEqual(original)
      expect(records.has('secret_setup_pending:alice')).toBe(false)
      expect(network.keysSecretInit).not.toHaveBeenCalled()
      expect(e2ee.hasLocalSecretKey()).toBe(false)
    }
  )

  it('setupSecretKeys не возвращает код, если native encrypt отказал', async () => {
    const original = { uid: 'alice', encrypted: 'existing-protected-secret-key' }
    records.set('secret_keys_encrypted:alice', original)
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async () => { throw new Error('native failure') },
      decrypt: async () => { throw new Error('native failure') },
    } })
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    await expect(e2ee.setupSecretKeys(PASSWORD)).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.has('secret_keys:alice')).toBe(false)
    expect(records.get('secret_keys_encrypted:alice')).toEqual(original)
    expect(records.has('secret_setup_pending:alice')).toBe(false)
    expect(network.keysSecretInit).not.toHaveBeenCalled()
  })

  it('не переходит в plaintext, если удаление legacy-копии после sealing завершилось ошибкой', async () => {
    deleteFailure = key => key === 'secret_keys:alice'
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => `sealed:${text}`,
      decrypt: async (text: string) => text.slice(7),
    } })
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    await expect(e2ee.prepareSecretKeys()).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.has('secret_keys:alice')).toBe(false)
    expect(records.has('secret_keys_encrypted:alice')).toBe(true)
    expect(records.has('secret_setup_pending:alice')).toBe(false)
  })

  it('удаляет оставшийся plaintext после успешного чтения sealed secret keys', async () => {
    const { sealed } = await sealedAndPlainSecretRecords()
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => `sealed:${text}`,
      decrypt: async (text: string) => text.slice(7),
    } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.configure('token', 'alice')

    await expect(desktop.hasSecretKeysLocally()).resolves.toBe(true)
    expect(records.has('secret_keys:alice')).toBe(false)
    expect(records.get('secret_keys_encrypted:alice')).toEqual(sealed)
  })

  it('при ошибке удаления plaintext после чтения sealed бросает SecureStorageError и повторяет очистку', async () => {
    const { plain, sealed } = await sealedAndPlainSecretRecords()
    deleteFailure = key => key === 'secret_keys:alice'
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => `sealed:${text}`,
      decrypt: async (text: string) => text.slice(7),
    } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.configure('token', 'alice')

    await expect(desktop.hasSecretKeysLocally()).rejects.toThrow(desktop.SecureStorageError)
    expect(records.get('secret_keys:alice')).toEqual(plain)
    expect(records.get('secret_keys_encrypted:alice')).toEqual(sealed)
    expect(desktop.hasLocalSecretKey()).toBe(false)

    deleteFailure = null
    await expect(desktop.hasSecretKeysLocally()).resolves.toBe(true)
    expect(records.has('secret_keys:alice')).toBe(false)
  })

  it('не открывает plaintext secret keys при отказе native decrypt', async () => {
    const original = { uid: 'alice', encrypted: 'existing-protected-secret-key' }
    records.set('secret_keys_encrypted:alice', original)
    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => `sealed:${text}`,
      decrypt: async () => { throw new Error('native failure') },
    } })
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    await expect(e2ee.hasSecretKeysLocally()).rejects.toThrow(e2ee.SecureStorageError)
    expect(records.get('secret_keys_encrypted:alice')).toEqual(original)
    expect(records.has('secret_keys:alice')).toBe(false)
    expect(e2ee.hasLocalSecretKey()).toBe(false)
  })

  it('переносит старую plaintext-запись secret keys в защищённую без смены пары', async () => {
    const browser = await import('./e2ee')
    browser.configure('token', 'alice')
    const prepared = await browser.setupSecretKeys(PASSWORD)
    expect(records.has('secret_keys:alice')).toBe(true)
    expect(records.has('secret_keys_encrypted:alice')).toBe(false)

    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async (text: string) => `sealed:${text}`,
      decrypt: async (text: string) => text.slice(7),
    } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.configure('token', 'alice')

    await expect(desktop.hasSecretKeysLocally()).resolves.toBe(true)
    expect(records.has('secret_keys:alice')).toBe(false)
    expect((records.get('secret_keys_encrypted:alice') as { encrypted: string }).encrypted).toMatch(/^sealed:/)
    expect(prepared.recoveryCode).toMatch(/^[a-z2-9]{5}(?:-[a-z2-9]{5}){4}$/)
  })

  it('оставляет legacy plaintext нетронутой, если миграция secret keys в native storage не удалась', async () => {
    const browser = await import('./e2ee')
    browser.configure('token', 'alice')
    await browser.setupSecretKeys(PASSWORD)
    const original = records.get('secret_keys:alice')

    vi.stubGlobal('window', { electronSafeStorage: {
      isAvailable: async () => true,
      encrypt: async () => { throw new Error('native failure') },
      decrypt: async () => { throw new Error('native failure') },
    } })
    vi.resetModules()
    const desktop = await import('./e2ee')
    desktop.configure('token', 'alice')

    await expect(desktop.hasSecretKeysLocally()).rejects.toThrow(desktop.SecureStorageError)
    expect(records.get('secret_keys:alice')).toEqual(original)
    expect(records.has('secret_keys_encrypted:alice')).toBe(false)
    expect(desktop.hasLocalSecretKey()).toBe(false)
  })
})
