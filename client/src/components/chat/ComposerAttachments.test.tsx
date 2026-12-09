// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ComposerAttachments from './ComposerAttachments'

afterEach(cleanup)

const items = [
  { key: 'a:0', imageSrc: 'https://cdn.test/a.png', name: 'a.png', size: 2048 },
  { key: 'b:1', imageSrc: null, name: 'план.pdf', size: 1024 },
]

function draw(overrides: Partial<Parameters<typeof ComposerAttachments>[0]> = {}) {
  const props = {
    items,
    uploading: false,
    onRemove: vi.fn(),
    ...overrides,
  }
  render(<ComposerAttachments {...props} />)
  return props
}

describe('ComposerAttachments', () => {
  it('показывает миниатюры картинок и имена файлов; удаление зовёт onRemove с индексом', () => {
    const props = draw()

    expect(screen.getByAltText('')).toBeTruthy()
    expect((screen.getByAltText('') as HTMLImageElement).src).toContain('a.png')
    expect(screen.getByText('план.pdf')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Убрать план.pdf' }))
    expect(props.onRemove).toHaveBeenCalledWith(1)
  })

  it('removeDisabled блокирует кнопку удаления', () => {
    draw({ removeDisabled: true })
    expect((screen.getByRole('button', { name: 'Убрать a.png' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('uploading показывает строку загрузки; ошибки видны обе', () => {
    draw({ uploading: true, uploadError: 'Не удалось загрузить: 1', sendError: 'Слишком часто' })
    expect(screen.getByText('Загрузка файлов…')).toBeTruthy()
    expect(screen.getByText('Не удалось загрузить: 1')).toBeTruthy()
    expect(screen.getByText('Слишком часто')).toBeTruthy()
  })

  it('suppressed (редактирование) прячет список, загрузку и ошибку загрузки, но не ошибку отправки', () => {
    draw({ suppressed: true, uploading: true, uploadError: 'Не удалось загрузить: 1', sendError: 'Слишком часто' })
    expect(screen.queryByRole('button', { name: 'Убрать a.png' })).toBeNull()
    expect(screen.queryByText('Загрузка файлов…')).toBeNull()
    expect(screen.queryByText('Не удалось загрузить: 1')).toBeNull()
    expect(screen.getByText('Слишком часто')).toBeTruthy()
  })
})
