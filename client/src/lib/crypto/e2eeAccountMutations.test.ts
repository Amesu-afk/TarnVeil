import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unwrapMasterKey } from './e2ee'

const network = vi.hoisted(() => ({
  keysMe: vi.fn(),
  keysInit: vi.fn(),
  keysBackups: vi.fn(),
  keysMaster: vi.fn(),
  keysMasterSave: vi.fn(),
  keysRetired: vi.fn(),
  keysRewrap: vi.fn(),
}))
const escrow = vi.hoisted(() => ({ enabled: false, publicKey: '' }))
vi.mock('../net/api', () => ({ api: network }))
vi.mock('./escrowKey', () => ({
  escrowEnabled: () => escrow.enabled,
  get ADMIN_ESCROW_PUBLIC_KEY() { return escrow.publicKey },
}))
vi.mock('../platform/nativeNotifications', () => ({ syncNativeNotificationSession: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../net/sessionToken', () => ({ currentToken: (t: string) => t, onTokenRenewed: vi.fn() }))
vi.mock('../platform/platform', () => ({ IS_TAURI: false }))

const masterConflict = () => Object.assign(new Error('Master Key изменился'), {
  data: { code: 'master_version_conflict' },
})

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

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  records.clear()
  escrow.enabled = false
  escrow.publicKey = ''
  fakeDatabase()
  vi.stubGlobal('window', {})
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
})
afterEach(() => vi.unstubAllGlobals())

describe('подтверждение паролём key mutations', () => {
  it('передаёт текущий пароль в bootstrap и связывает первый код с будущим Master Key', async () => {
    const e2ee = await import('./e2ee')
    const password = 'Current-Password!'
    const result = await e2ee.bootstrapWithPassword('token', 'alice', password, { issueRecoveryCode: true })

    expect(network.keysInit).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'token', password)
    expect(network.keysBackups).toHaveBeenCalledWith(
      expect.objectContaining({ recoveryEncPrivKey: expect.any(String), recoveryVerifier: expect.any(String) }),
      'token',
      password
    )
    // До создания MK recoveryMasterWrapper ещё нет — его добавляет ensureMasterKey.
    expect(network.keysBackups.mock.calls[0][0].recoveryMasterWrapper).toBeUndefined()
    expect(network.keysMasterSave).toHaveBeenCalledWith(
      expect.objectContaining({ expectedMkVersion: 0, mkEncPrivKey: expect.any(String), wrappers: expect.any(Array) }),
      'token',
      password
    )

    const wrappers = network.keysMasterSave.mock.calls[0][0].wrappers as { kind: string; ciphertext: string }[]
    const byPassword = wrappers.find(wrapper => wrapper.kind === 'password')!
    const byCode = wrappers.find(wrapper => wrapper.kind === 'recovery_code')!
    const masterByPassword = await unwrapMasterKey(byPassword.ciphertext, password)
    const masterByCode = await unwrapMasterKey(byCode.ciphertext, result.recoveryCode!)
    expect(Buffer.from(await crypto.subtle.exportKey('raw', masterByCode))).toEqual(
      Buffer.from(await crypto.subtle.exportKey('raw', masterByPassword))
    )
  })

  it('после master_version_conflict обновляет snapshot и повторяет только недостающие обёртки', async () => {
    const e2ee = await import('./e2ee')
    const password = 'Current-Password!'
    const prepared = await e2ee.bootstrapWithPassword('token', 'alice', password, { issueRecoveryCode: true })
    const created = network.keysMasterSave.mock.calls[0][0] as {
      mkEncPrivKey: string
      wrappers: { kind: string; ciphertext: string; sealedSecret?: string }[]
    }
    const pubKey = network.keysInit.mock.calls[0][0] as string
    const passwordWrapper = created.wrappers.find((wrapper) => wrapper.kind === 'password')!

    network.keysMasterSave.mockReset()
      .mockRejectedValueOnce(masterConflict())
      .mockResolvedValueOnce({})
    network.keysMaster.mockReset()
      .mockResolvedValueOnce({
        mkVersion: 1,
        mkEncPrivKey: created.mkEncPrivKey,
        pubKey,
        wrappers: [],
        hasEscrowWrapper: false,
      })
      .mockResolvedValueOnce({
        mkVersion: 2,
        mkEncPrivKey: created.mkEncPrivKey,
        pubKey,
        wrappers: [passwordWrapper],
        hasEscrowWrapper: false,
      })

    await e2ee.ensureMasterKey(password, prepared.recoveryCode)

    expect(network.keysMaster).toHaveBeenCalledTimes(2)
    expect(network.keysMasterSave).toHaveBeenCalledTimes(2)
    expect(network.keysMasterSave.mock.calls[0][0]).toMatchObject({ expectedMkVersion: 1 })
    expect(network.keysMasterSave.mock.calls[0][0]).not.toHaveProperty('mkEncPrivKey')
    expect(network.keysMasterSave.mock.calls[0][0]).not.toHaveProperty('reset')
    expect(network.keysMasterSave.mock.calls[1][0]).toEqual({
      expectedMkVersion: 2,
      wrappers: [expect.objectContaining({ kind: 'recovery_code' })],
    })
  })

  it('не повторяет reset после master_version_conflict', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    )
    const pubKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64')
    records.set('self:bob', { uid: 'bob', priv: pair.privateKey })
    const e2ee = await import('./e2ee')
    e2ee.activate('token', 'bob')
    await expect(e2ee.exportMasterKeyB64()).resolves.toBeNull()

    network.keysMasterSave.mockReset().mockRejectedValue(masterConflict())
    network.keysMaster
      .mockResolvedValueOnce({
        mkVersion: 1,
        mkEncPrivKey: Buffer.from('stale-master').toString('base64'),
        pubKey,
        wrappers: [{ kind: 'password', ciphertext: 'stale-wrapper' }],
        hasEscrowWrapper: false,
      })
      .mockResolvedValueOnce({
        mkVersion: 2,
        mkEncPrivKey: Buffer.from('winner-master').toString('base64'),
        pubKey,
        wrappers: [{ kind: 'password', ciphertext: 'winner-wrapper' }],
        hasEscrowWrapper: false,
      })

    await e2ee.ensureMasterKey('Current-Password!')

    expect(network.keysMaster).toHaveBeenCalledTimes(2)
    expect(network.keysMasterSave).toHaveBeenCalledTimes(1)
    expect(network.keysMasterSave.mock.calls[0][0]).toMatchObject({
      expectedMkVersion: 1,
      reset: true,
      mkEncPrivKey: expect.any(String),
    })
  })

  it('не повторяет создание Master Key после master_version_conflict', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    )
    const pubKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64')
    records.set('self:bob', { uid: 'bob', priv: pair.privateKey })
    const e2ee = await import('./e2ee')
    e2ee.activate('token', 'bob')
    await expect(e2ee.exportMasterKeyB64()).resolves.toBeNull()

    network.keysMasterSave.mockReset().mockRejectedValue(masterConflict())
    network.keysMaster.mockReset()
      .mockResolvedValueOnce({
        mkVersion: 0,
        mkEncPrivKey: null,
        pubKey,
        wrappers: [],
        hasEscrowWrapper: false,
      })
      .mockResolvedValueOnce({
        mkVersion: 1,
        mkEncPrivKey: Buffer.from('winner-master').toString('base64'),
        pubKey,
        wrappers: [{ kind: 'password', ciphertext: 'winner-wrapper' }],
        hasEscrowWrapper: false,
      })

    await e2ee.ensureMasterKey('Current-Password!')

    expect(network.keysMaster).toHaveBeenCalledTimes(2)
    expect(network.keysMasterSave).toHaveBeenCalledTimes(1)
    expect(network.keysMasterSave.mock.calls[0][0]).toMatchObject({
      expectedMkVersion: 0,
      mkEncPrivKey: expect.any(String),
    })
    expect(network.keysMasterSave.mock.calls[0][0]).not.toHaveProperty('reset')
  })

  it('перевыпуск кода атомарно обновляет recoveryMasterWrapper, и старый код её не открывает', async () => {
    const e2ee = await import('./e2ee')
    const password = 'Current-Password!'
    const first = await e2ee.bootstrapWithPassword('token', 'alice', password, { issueRecoveryCode: true })
    const wrappers = network.keysMasterSave.mock.calls[0][0].wrappers as { kind: string; ciphertext: string }[]
    const originalMaster = await unwrapMasterKey(wrappers.find(wrapper => wrapper.kind === 'password')!.ciphertext, password)

    const second = await e2ee.createRecoveryCode(password)
    const backups = network.keysBackups.mock.calls[1][0] as {
      recoveryEncPrivKey: string
      recoveryVerifier: string
      recoveryMasterWrapper: string
    }
    expect(network.keysBackups.mock.calls[1][1]).toBe('token')
    expect(network.keysBackups.mock.calls[1][2]).toBe(password)
    expect(backups.recoveryMasterWrapper).toBeTruthy()
    const rewrappedMaster = await unwrapMasterKey(backups.recoveryMasterWrapper, second)
    expect(Buffer.from(await crypto.subtle.exportKey('raw', rewrappedMaster))).toEqual(
      Buffer.from(await crypto.subtle.exportKey('raw', originalMaster))
    )
    await expect(unwrapMasterKey(backups.recoveryMasterWrapper, first.recoveryCode!)).rejects.toThrow()
  })

  it('передаёт текущий пароль в ensureEscrowBackup', async () => {
    const e2ee = await import('./e2ee')
    const password = 'Current-Password!'
    await e2ee.bootstrapWithPassword('token', 'alice', password)
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    )
    escrow.publicKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64')
    escrow.enabled = true

    await e2ee.ensureEscrowBackup(password)
    expect(network.keysBackups).toHaveBeenCalledWith(
      expect.objectContaining({ escrowEncPrivKey: expect.any(String) }),
      'token',
      password
    )
  })

  it('передаёт новый пароль как currentPassword в keysRewrap', async () => {
    const e2ee = await import('./e2ee')
    await e2ee.bootstrapWithPassword('token', 'alice', 'Old-Password!')
    network.keysMe.mockResolvedValue({ pubKey: null, encPrivKey: null })

    await e2ee.rewrapForNewPassword('New-Password!')
    expect(network.keysRewrap).toHaveBeenCalledWith(expect.any(String), 'token', 'New-Password!')
  })
})
