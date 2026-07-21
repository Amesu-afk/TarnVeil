import { afterEach, describe, expect, it, vi } from 'vitest'
import { revokeTarnMediaUser } from './tarnmediaAdmin'

const originalEnv = { ...process.env }
const originalFetch = globalThis.fetch

afterEach(() => {
  process.env = { ...originalEnv }
  globalThis.fetch = originalFetch
})

describe('TarnMedia global revocation', () => {
  it('requires a configured control plane and sends a global revoke command', async () => {
    process.env.TARNMEDIA_CONTROL_SECRET = 'control-secret-that-is-long-enough-for-tests'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:8089'
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }))
    globalThis.fetch = fetchMock

    await revokeTarnMediaUser('user-1')

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:8089/v1/control')
    expect(options?.headers).toMatchObject({ authorization: `Bearer ${process.env.TARNMEDIA_CONTROL_SECRET}` })
    expect(JSON.parse(String(options?.body))).toMatchObject({ action: 'revokeUser', userId: 'user-1' })
  })

  it('fails closed when global revocation cannot be authenticated', async () => {
    delete process.env.TARNMEDIA_CONTROL_SECRET
    await expect(revokeTarnMediaUser('user-1')).rejects.toThrow(/not configured/)
  })
})
