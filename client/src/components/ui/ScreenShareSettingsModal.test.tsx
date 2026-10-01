// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ScreenShareSettingsModal from './ScreenShareSettingsModal'
import { DEFAULT_SCREEN_SHARE_SETTINGS } from '../../lib/screenShare'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderSettings(onStart = vi.fn(async () => {}), onClose = vi.fn()) {
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn() } })
  render(<ScreenShareSettingsModal initialSettings={DEFAULT_SCREEN_SHARE_SETTINGS} onStart={onStart} onClose={onClose} />)
  return { onStart, onClose }
}

describe('настройки демонстрации', () => {
  it('ждёт запуска и передаёт выбранные разрешение, FPS и звук', async () => {
    const { onStart } = renderSettings()
    expect(onStart).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Разрешение'), { target: { value: '1440' } })
    fireEvent.change(screen.getByLabelText('Частота кадров'), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Передавать звук' }))
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledWith({ resolution: 1440, frameRate: 60, audio: false }))
  })

  it('отмена закрывает окно, не запуская захват', () => {
    const { onStart, onClose } = renderSettings()
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(onClose).toHaveBeenCalledWith(false)
    expect(onStart).not.toHaveBeenCalled()
  })

  it('не запускает второй захват и сообщает об отмене ожидающего первого', async () => {
    let finish!: () => void
    const onStart = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const { onClose } = renderSettings(onStart)
    const start = screen.getByRole('button', { name: 'Начать демонстрацию' })
    fireEvent.click(start)
    fireEvent.click(start)
    expect(onStart).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(onClose).toHaveBeenCalledWith(true)
    finish()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Начать демонстрацию' })).toBeTruthy())
  })

  it('после отмены системного выбора позволяет повторить запуск', async () => {
    const onStart = vi.fn()
      .mockRejectedValueOnce(new DOMException('canceled', 'NotAllowedError'))
      .mockResolvedValueOnce(undefined)
    renderSettings(onStart)
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('не предлагает запуск на устройстве без захвата экрана', () => {
    vi.stubGlobal('navigator', { mediaDevices: {} })
    const onStart = vi.fn(async () => {})
    render(<ScreenShareSettingsModal initialSettings={DEFAULT_SCREEN_SHARE_SETTINGS} onStart={onStart} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    expect(onStart).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('недоступна')
  })
})
