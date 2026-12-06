import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPendingTarnMediaControl, mediaRoomParticipantLimit, revokeTarnMediaUser } from './tarnmediaAdmin'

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

describe('TarnMedia control retry queue', () => {
  it('redelivers a lost revocation with its original timestamp', async () => {
    process.env.TARNMEDIA_CONTROL_SECRET = 'retry-test-control-secret-long-enough'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18094'
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }))
    globalThis.fetch = fetchMock

    // Опустошаем очередь от прежних тестов файла, чтобы счётчики ниже были точны.
    await flushPendingTarnMediaControl()
    fetchMock.mockClear()
    fetchMock
      .mockRejectedValueOnce(new Error('control plane unavailable'))
      .mockResolvedValue(new Response('', { status: 200 }))

    await expect(revokeTarnMediaUser('user-2')).rejects.toThrow('control plane unavailable')
    expect(fetchMock).toHaveBeenCalledOnce()

    await flushPendingTarnMediaControl()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const bodies = fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))
    expect(bodies[0]).toMatchObject({ action: 'revokeUser', userId: 'user-2' })
    expect(bodies[1].revokedBeforeMs).toBe(bodies[0].revokedBeforeMs)

    // После доставки очередь пуста: повторный flush ничего не отправляет.
    await flushPendingTarnMediaControl()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('TarnMedia room capacity', () => {
  it('reads the running SFU limit through the authenticated control plane', async () => {
    process.env.TARNMEDIA_CONTROL_SECRET = 'capacity-test-runtime-secret-long-enough'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18089'
    process.env.TARNMEDIA_MAX_PEERS_PER_ROOM = '25'
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ maxPeersPerRoom: 50 }))
    globalThis.fetch = fetchMock

    expect(await mediaRoomParticipantLimit()).toBe(50)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:18089/v1/capabilities')
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer capacity-test-runtime-secret-long-enough' })
  })

  it('shares one pending request between concurrent room joins', async () => {
    process.env.TARNMEDIA_CONTROL_SECRET = 'capacity-test-concurrent-secret-long-enough'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18090'
    let finish!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    globalThis.fetch = fetchMock

    const joins = Array.from({ length: 30 }, () => mediaRoomParticipantLimit())
    expect(fetchMock).toHaveBeenCalledOnce()
    finish(Response.json({ maxPeersPerRoom: 40 }))
    expect(await Promise.all(joins)).toEqual(Array(30).fill(40))
    expect(await mediaRoomParticipantLimit()).toBe(40)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('uses the configured fallback for an older control plane or an invalid reply', async () => {
    process.env.TARNMEDIA_CONTROL_SECRET = 'capacity-test-fallback-secret-long-enough'
    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18091'
    process.env.TARNMEDIA_MAX_PEERS_PER_ROOM = '12'
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('', { status: 404 }))
    expect(await mediaRoomParticipantLimit()).toBe(12)

    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18092'
    globalThis.fetch = vi.fn().mockResolvedValue(Response.json({ maxPeersPerRoom: 500 }))
    expect(await mediaRoomParticipantLimit()).toBe(12)

    process.env.TARNMEDIA_CONTROL_URL = 'http://127.0.0.1:18093'
    process.env.TARNMEDIA_MAX_PEERS_PER_ROOM = '500'
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('control plane unavailable'))
    expect(await mediaRoomParticipantLimit()).toBe(25)
  })
})
