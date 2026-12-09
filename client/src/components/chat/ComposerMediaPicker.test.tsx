// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ComposerMediaPicker from './ComposerMediaPicker'

vi.mock('../MediaPicker', () => ({
  default: ({
    tab,
    mediaEnabled,
    onPickEmoji,
    onPickGif,
    onClose,
  }: {
    tab: string
    mediaEnabled: boolean
    onPickEmoji: (emoji: string) => void
    onPickGif: (gif: { url: string }) => void
    onClose: () => void
  }) => (
    <div data-testid="picker" data-tab={tab} data-media-enabled={String(mediaEnabled)}>
      <button type="button" onClick={() => onPickEmoji('😀')}>эмодзи</button>
      <button type="button" onClick={() => onPickGif({ url: 'g.gif' })}>гифка</button>
      <button type="button" onClick={onClose}>закрыть</button>
    </div>
  ),
}))

afterEach(cleanup)

function draw(overrides: Partial<Parameters<typeof ComposerMediaPicker>[0]> = {}) {
  const props = {
    tab: 'emoji' as const,
    editing: false,
    onTabChange: vi.fn(),
    onPickEmoji: vi.fn(),
    onPickGif: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  render(<ComposerMediaPicker {...props} />)
  return props
}

describe('ComposerMediaPicker', () => {
  it('без открытой вкладки ничего не рендерит', () => {
    draw({ tab: null })
    expect(screen.queryByTestId('picker')).toBeNull()
  })

  it('пробрасывает выбор эмодзи, гифки и закрытие в вызывающий композер', () => {
    const props = draw({ tab: 'gifs' })
    const picker = screen.getByTestId('picker')
    expect(picker.getAttribute('data-tab')).toBe('gifs')
    expect(picker.getAttribute('data-media-enabled')).toBe('true')

    fireEvent.click(screen.getByText('эмодзи'))
    expect(props.onPickEmoji).toHaveBeenCalledWith('😀')

    fireEvent.click(screen.getByText('гифка'))
    expect(props.onPickGif).toHaveBeenCalledWith({ url: 'g.gif' })

    fireEvent.click(screen.getByText('закрыть'))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('при редактировании форсит вкладку эмодзи и отключает медиа', () => {
    draw({ tab: 'stickers', editing: true })
    const picker = screen.getByTestId('picker')
    expect(picker.getAttribute('data-tab')).toBe('emoji')
    expect(picker.getAttribute('data-media-enabled')).toBe('false')
  })
})
