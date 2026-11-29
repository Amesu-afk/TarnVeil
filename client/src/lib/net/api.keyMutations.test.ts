import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))
vi.mock('../platform/platform', () => ({ IS_DESKTOP: false, IS_ELECTRON: false, IS_TAURI: false }))

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

function lastRequest(): { path: string; body: Record<string, unknown> } {
  const [path, options] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
  return { path, body: JSON.parse(String(options.body)) }
}

describe('API ключевых мутаций', () => {
  it('передаёт currentPassword в init, backups, master и rewrap', async () => {
    await api.keysInit('pub', 'enc', 'token', 'current-password')
    expect(lastRequest()).toEqual({
      path: expect.stringContaining('/keys/init'),
      body: { pubKey: 'pub', encPrivKey: 'enc', currentPassword: 'current-password' },
    })

    await api.keysBackups({
      recoveryEncPrivKey: 'recovery-private',
      recoveryVerifier: 'verifier',
      recoveryMasterWrapper: 'recovery-master',
    }, 'token', 'current-password')
    expect(lastRequest()).toEqual({
      path: expect.stringContaining('/keys/backups'),
      body: {
        recoveryEncPrivKey: 'recovery-private',
        recoveryVerifier: 'verifier',
        recoveryMasterWrapper: 'recovery-master',
        currentPassword: 'current-password',
      },
    })

    await api.keysMasterSave({ expectedMkVersion: 7, wrappers: [{ kind: 'password', ciphertext: 'wrapped' }], reset: true }, 'token', 'current-password')
    expect(lastRequest()).toEqual({
      path: expect.stringContaining('/keys/master'),
      body: { expectedMkVersion: 7, wrappers: [{ kind: 'password', ciphertext: 'wrapped' }], reset: true, currentPassword: 'current-password' },
    })

    await api.keysRewrap('enc', 'token', 'current-password')
    expect(lastRequest()).toEqual({
      path: expect.stringContaining('/keys/rewrap'),
      body: { encPrivKey: 'enc', currentPassword: 'current-password' },
    })
  })

  it('передаёт currentPassword при первичной публикации secret keys', async () => {
    const backup = { salt: 'salt', iv: 'iv', ciphertext: 'ciphertext', verifier: 'verifier' }
    await api.keysSecretInit('pub', 'enc', backup, 'token', 'current-password')
    expect(lastRequest()).toEqual({
      path: expect.stringContaining('/keys/secret'),
      body: { pubKey: 'pub', encPrivKey: 'enc', backup, currentPassword: 'current-password' },
    })
  })
})
