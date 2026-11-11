// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import DmAttachmentView from './DmAttachmentView'

// Первый компонентный тест: проверяет вложение личных сообщений, где легко
// ошибиться незаметно — зашифрованный файл до расшифровки не должен «протекать»
// прямой ссылкой на сервер.

vi.mock('../lib/net/api', () => ({
  fileUrl: (url: string) => `https://cdn.test${url}`,
}))

const decryptFile = vi.fn()
vi.mock('../lib/crypto/e2ee', () => ({
  decryptFile: (...args: unknown[]) => decryptFile(...args),
}))

const downloadFile = vi.fn()
vi.mock('../lib/download', () => ({
  downloadFile: (...args: unknown[]) => downloadFile(...args),
}))

afterEach(() => {
  cleanup()
  decryptFile.mockReset()
  downloadFile.mockReset()
  vi.unstubAllGlobals()
})

describe('вложение без шифрования', () => {
  it('картинку показывает прямой ссылкой', () => {
    render(<DmAttachmentView url="/uploads/a.png" fileKey={null} mimeType="image/png" name="кот" />)
    const img = screen.getByRole('img')
    expect(img).toHaveProperty('src', 'https://cdn.test/uploads/a.png')
  })

  it('прочий файл — ссылкой с именем', () => {
    render(<DmAttachmentView url="/uploads/b.pdf" fileKey={null} mimeType="application/pdf" name="счёт.pdf" />)
    const link = screen.getByRole('link')
    expect(link).toHaveProperty('href', 'https://cdn.test/uploads/b.pdf')
    expect(link.textContent).toContain('счёт.pdf')
  })

  it('файл без имени не оставляет пустую ссылку', () => {
    render(<DmAttachmentView url="/uploads/c.bin" fileKey={null} mimeType="application/octet-stream" name="" />)
    expect(screen.getByRole('link').textContent).toContain('файл')
  })

  it('файл скачивается под исходным именем, а не открывается вкладкой', () => {
    render(<DmAttachmentView url="/uploads/b.pdf" fileKey={null} mimeType="application/pdf" name="счёт 2026.pdf" />)
    const link = screen.getByRole('link')
    expect(link.getAttribute('download')).toBe('счёт 2026.pdf')
    fireEvent.click(link)
    expect(downloadFile).toHaveBeenCalledWith('https://cdn.test/uploads/b.pdf', 'счёт 2026.pdf')
  })
})

describe('зашифрованное вложение', () => {
  it('до расшифровки показывает ожидание и НЕ раскрывает прямую ссылку', () => {
    decryptFile.mockReturnValue(new Promise(() => {})) // никогда не завершается
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) }))

    render(<DmAttachmentView url="/uploads/enc.png" fileKey="ключ" mimeType="image/png" name="секрет" />)

    expect(screen.getByText('Расшифровка…')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    expect(document.body.innerHTML).not.toContain('cdn.test')
  })

  it('после расшифровки показывает картинку из blob, а не с сервера', async () => {
    decryptFile.mockResolvedValue(new Blob(['x'], { type: 'image/png' }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) }))
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:decrypted', revokeObjectURL: () => {} })

    render(<DmAttachmentView url="/uploads/enc.png" fileKey="ключ" mimeType="image/png" name="секрет" />)

    await waitFor(() => expect(screen.getByRole('img')).toBeTruthy())
    expect(screen.getByRole('img')).toHaveProperty('src', 'blob:decrypted')
  })

  it('на сбое расшифровки сообщает об ошибке, а не показывает битый файл', async () => {
    decryptFile.mockRejectedValue(new Error('чужой ключ'))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) }))

    render(<DmAttachmentView url="/uploads/enc.png" fileKey="ключ" mimeType="image/png" name="секрет" />)

    await waitFor(() => expect(screen.getByText('Не удалось расшифровать вложение')).toBeTruthy())
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('недоступный файл тоже даёт понятную ошибку', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('сеть')))

    render(<DmAttachmentView url="/uploads/enc.png" fileKey="ключ" mimeType="image/png" name="секрет" />)

    await waitFor(() => expect(screen.getByText('Не удалось расшифровать вложение')).toBeTruthy())
  })
})
