import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({
  keysSecret: vi.fn(),
  keysSecretInit: vi.fn(),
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

type SecretBackup = { salt: string; iv: string; ciphertext: string; verifier: string }
const PASSWORD = 'Current-Password!'
const existsError = () => Object.assign(new Error('Ключ секретных чатов уже создан'), {
  data: { code: 'secret_key_exists' },
})

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  records.clear()
  fakeDatabase()
  vi.stubGlobal('window', {})
  network.keysSecret.mockResolvedValue({ pubKey: null, encPrivKey: null, keyVersion: 0, backup: null })
  network.keysSecretInit.mockResolvedValue({ ok: true, keyVersion: 1 })
})
afterEach(() => vi.unstubAllGlobals())

describe('двухфазная настройка ключей секретных чатов', () => {
  it('не генерирует и не показывает новый код, если серверный secret key уже существует', async () => {
    network.keysSecret.mockResolvedValue({
      pubKey: 'existing-public-key',
      encPrivKey: 'existing-private-key',
      keyVersion: 1,
      backup: { salt: 'salt', iv: 'iv', ciphertext: 'ciphertext', updatedAt: '2026-11-27T00:00:00.000Z' },
    })
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    await expect(e2ee.prepareSecretKeys()).rejects.toThrow(e2ee.SecretKeyExistsError)
    expect(network.keysSecret).toHaveBeenCalledWith('token')
    expect(records.has('secret_keys:alice')).toBe(false)
    expect(records.has('secret_setup_pending:alice')).toBe(false)
    expect(network.keysSecretInit).not.toHaveBeenCalled()
  })

  it('готовит локальное состояние до сети и повторяет публикацию с тем же pending и кодом', async () => {
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    const prepared = await e2ee.prepareSecretKeys()
    const pending = records.get('secret_setup_pending:alice') as {
      pubKey: string
      encPrivKey: string
      backup: SecretBackup
    }
    expect(pending.pubKey).toBeTruthy()
    expect(pending.encPrivKey).toBeTruthy()
    expect(pending.backup.ciphertext).toBeTruthy()
    expect(JSON.stringify(pending)).not.toContain(prepared.recoveryCode)
    expect(records.has('secret_keys:alice')).toBe(true)
    expect(network.keysSecretInit).not.toHaveBeenCalled()

    // Повторная подготовка в той же сессии не создаёт новую пару/код.
    await expect(e2ee.prepareSecretKeys()).resolves.toEqual({ recoveryCode: prepared.recoveryCode })
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)

    network.keysSecretInit.mockRejectedValueOnce(new Error('lost response'))
    await expect(e2ee.commitSecretKeys(PASSWORD)).rejects.toThrow('lost response')
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)

    await expect(e2ee.commitSecretKeys(PASSWORD)).resolves.toBeUndefined()
    expect(network.keysSecretInit).toHaveBeenCalledTimes(2)
    expect(network.keysSecretInit).toHaveBeenNthCalledWith(1, pending.pubKey, pending.encPrivKey, pending.backup, 'token', PASSWORD)
    expect(network.keysSecretInit).toHaveBeenNthCalledWith(2, pending.pubKey, pending.encPrivKey, pending.backup, 'token', PASSWORD)
    expect(records.has('secret_setup_pending:alice')).toBe(false)
    await expect(e2ee.hasSecretKeysLocally()).resolves.toBe(true)
  })

  it('после reload возобновляет подготовку сохранённым кодом и публикует тот же pending', async () => {
    const first = await import('./e2ee')
    first.configure('token', 'alice')
    const prepared = await first.prepareSecretKeys()
    const pending = records.get('secret_setup_pending:alice')
    const local = records.get('secret_keys:alice')

    // Records сохраняются как IndexedDB между перезагрузками, module state — нет.
    vi.resetModules()
    const reloaded = await import('./e2ee')
    reloaded.configure('token', 'alice')
    // Pending уже есть: resume/retry не должен делать раннюю read-only проверку.
    network.keysSecret.mockRejectedValue(new Error('read-only check unavailable'))

    await expect(reloaded.prepareSecretKeys()).rejects.toThrow(reloaded.SecretSetupResumeError)
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
    expect(records.get('secret_keys:alice')).toEqual(local)

    await expect(reloaded.prepareSecretKeys(prepared.recoveryCode)).resolves.toEqual({
      recoveryCode: prepared.recoveryCode,
    })
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
    expect(records.get('secret_keys:alice')).toEqual(local)

    await reloaded.commitSecretKeys(PASSWORD)
    expect(network.keysSecretInit).toHaveBeenCalledTimes(1)
    expect(network.keysSecretInit).toHaveBeenCalledWith(
      (pending as { pubKey: string }).pubKey,
      (pending as { encPrivKey: string }).encPrivKey,
      (pending as { backup: SecretBackup }).backup,
      'token',
      PASSWORD
    )
    expect(records.has('secret_setup_pending:alice')).toBe(false)
    expect(network.keysSecret).toHaveBeenCalledTimes(1)
  })

  it('неверный сохранённый код не меняет pending и локальный ключ после reload', async () => {
    const first = await import('./e2ee')
    first.configure('token', 'alice')
    const prepared = await first.prepareSecretKeys()
    const pending = records.get('secret_setup_pending:alice')
    const local = records.get('secret_keys:alice')
    const wrongCode = prepared.recoveryCode.startsWith('z')
      ? 'aaaaa-aaaaa-aaaaa-aaaaa-aaaaa'
      : 'zzzzz-zzzzz-zzzzz-zzzzz-zzzzz'

    vi.resetModules()
    const reloaded = await import('./e2ee')
    reloaded.configure('token', 'alice')

    await expect(reloaded.prepareSecretKeys(wrongCode)).rejects.toThrow(/Сохранённый код не подходит/)
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
    expect(records.get('secret_keys:alice')).toEqual(local)
    await expect(reloaded.hasSecretKeysLocally()).resolves.toBe(true)

    // После ошибки правильный код всё ещё может возобновить ту же настройку.
    await expect(reloaded.prepareSecretKeys(prepared.recoveryCode)).resolves.toEqual({
      recoveryCode: prepared.recoveryCode,
    })
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
  })

  it('считает setup завершённым, если ответ потерян, но сервер вернул тот же ключ', async () => {
    let published: { pubKey: string; encPrivKey: string; backup: SecretBackup } | null = null
    network.keysSecretInit.mockImplementation(async (pubKey: string, encPrivKey: string, backup: SecretBackup) => {
      if (!published) {
        published = { pubKey, encPrivKey, backup }
        throw new Error('response lost after commit')
      }
      throw existsError()
    })
    network.keysSecret.mockImplementation(async () => published ? {
      pubKey: published.pubKey,
      encPrivKey: published.encPrivKey,
      keyVersion: 1,
      backup: { ...published.backup, updatedAt: '2026-11-27T00:00:00.000Z' },
    } : { pubKey: null, encPrivKey: null, keyVersion: 0, backup: null })

    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')
    const prepared = await e2ee.prepareSecretKeys()
    const pending = records.get('secret_setup_pending:alice')

    await expect(e2ee.commitSecretKeys(PASSWORD)).rejects.toThrow('response lost after commit')
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
    await expect(e2ee.commitSecretKeys(PASSWORD)).resolves.toBeUndefined()

    expect(network.keysSecretInit).toHaveBeenCalledTimes(2)
    expect(network.keysSecretInit.mock.calls[0]).toEqual(network.keysSecretInit.mock.calls[1])
    expect(records.has('secret_setup_pending:alice')).toBe(false)
    expect(prepared.recoveryCode).toMatch(/^[a-z2-9]{5}(?:-[a-z2-9]{5}){4}$/)
  })

  it('оставляет pending и просит восстановление, если secret_key_exists относится к другому ключу', async () => {
    network.keysSecretInit.mockRejectedValue(existsError())

    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')
    await e2ee.prepareSecretKeys()
    const pending = records.get('secret_setup_pending:alice')
    // Другой ключ появился уже после подготовки: commit обязан сравнить его
    // с pending, а ранняя read-only проверка здесь уже не применяется.
    network.keysSecret.mockResolvedValue({
      pubKey: 'another-public-key',
      encPrivKey: 'another-private-key',
      keyVersion: 1,
      backup: { salt: 'salt', iv: 'iv', ciphertext: 'ciphertext', updatedAt: '2026-11-27T00:00:00.000Z' },
    })

    await expect(e2ee.commitSecretKeys(PASSWORD)).rejects.toThrow(e2ee.SecretKeyExistsError)
    expect(records.get('secret_setup_pending:alice')).toEqual(pending)
  })

  it('совместимая setupSecretKeys всё ещё возвращает код после успешной публикации', async () => {
    const e2ee = await import('./e2ee')
    e2ee.configure('token', 'alice')

    const result = await e2ee.setupSecretKeys(PASSWORD)
    expect(result.recoveryCode).toMatch(/^[a-z2-9]{5}(?:-[a-z2-9]{5}){4}$/)
    expect(network.keysSecretInit).toHaveBeenCalledTimes(1)
    expect(network.keysSecretInit).toHaveBeenCalledWith(
      expect.any(String), expect.any(String), expect.any(Object), 'token', PASSWORD
    )
    expect(records.has('secret_setup_pending:alice')).toBe(false)
  })
})
