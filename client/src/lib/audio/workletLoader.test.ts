import { afterEach, describe, expect, it, vi } from 'vitest'
import { workletBlobUrl } from './workletLoader'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubBrowser(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('location', { origin: 'http://localhost:5173' })
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:mock') })
  vi.stubGlobal('fetch', fetchMock)
}

describe('workletBlobUrl', () => {
  it('не кэширует упавший fetch модуля: повторная попытка идёт в сеть снова', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue({ text: async () => 'export {}' })
    stubBrowser(fetchMock)
    const url = '/probe-fail.js'
    await expect(workletBlobUrl(url)).rejects.toThrow('network down')
    await expect(workletBlobUrl(url)).resolves.toBe('blob:mock')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('успешный модуль берёт из кэша без повторного fetch', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ text: async () => 'export {}' })
    stubBrowser(fetchMock)
    const url = '/probe-ok.js'
    await expect(workletBlobUrl(url)).resolves.toBe('blob:mock')
    await expect(workletBlobUrl(url)).resolves.toBe('blob:mock')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
