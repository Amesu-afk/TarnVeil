// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadFile } from './download'

// Атрибут download не действует на чужой origin: без перекачки в blob файл
// сохранялся под случайным серверным именем. Тест держит оба пути загрузки.

function captureClicks() {
  const clicks: Array<{ href: string; download: string }> = []
  const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.href, download: this.download })
  })
  return { clicks, restore: () => spy.mockRestore() }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('downloadFile', () => {
  it('blob-ссылку отдаёт загрузчику напрямую и чистит имя файла', async () => {
    const { clicks, restore } = captureClicks()

    await downloadFile('blob:decrypted', 'договор/2026.pdf')
    restore()

    expect(clicks).toEqual([{ href: 'blob:decrypted', download: 'договор_2026.pdf' }])
  })

  it('файл с чужого origin перекачивает в blob, чтобы сохранить имя', async () => {
    const { clicks, restore } = captureClicks()
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: () => 'blob:saved',
      revokeObjectURL: () => {},
    }))

    await downloadFile('http://127.0.0.1:3001/uploads/a.pdf', 'счёт.pdf')
    restore()

    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:3001/uploads/a.pdf')
    expect(clicks).toEqual([{ href: 'blob:saved', download: 'счёт.pdf' }])
  })
})
