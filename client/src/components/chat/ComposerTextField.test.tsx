// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ComposerTextField from './ComposerTextField'

afterEach(cleanup)

const ref = { current: null }

function draw(overrides: Partial<Parameters<typeof ComposerTextField>[0]> = {}) {
  const props = {
    textareaRef: ref,
    text: '',
    placeholder: 'Сообщение…',
    onChange: vi.fn(),
    onEmojiClick: vi.fn(),
    ...overrides,
  }
  const view = render(
    <ComposerTextField {...props}>
      <span>оверлей поля</span>
    </ComposerTextField>
  )
  return { props, container: view.container }
}

describe('ComposerTextField', () => {
  it('рендерит textarea с плейсхолдером и пробрасывает change/keydown/focus', () => {
    const onKeyDown = vi.fn()
    const onFocus = vi.fn()
    draw({ text: 'привет', onKeyDown, onFocus })

    const textarea = screen.getByPlaceholderText('Сообщение…') as HTMLTextAreaElement
    expect(textarea.value).toBe('привет')

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onKeyDown).toHaveBeenCalled()
    fireEvent.focus(textarea)
    expect(onFocus).toHaveBeenCalled()
  })

  it('multiline добавляет класс полю, disabled блокирует ввод, maxLength уходит в textarea', () => {
    const { container } = draw({ multiline: true, disabled: true, maxLength: 2000 })
    expect(container.querySelector('.ms-comp-field')?.classList.contains('multiline')).toBe(true)
    const textarea = screen.getByPlaceholderText('Сообщение…') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    expect(textarea.maxLength).toBe(2000)
  })

  it('кнопка эмодзи кликабельна и отключается emojiDisabled; children рендерятся внутри поля', () => {
    const { props } = draw()
    fireEvent.click(screen.getByTitle('Эмодзи, GIF и стикеры'))
    expect(props.onEmojiClick).toHaveBeenCalledTimes(1)
    expect(screen.getByText('оверлей поля')).toBeTruthy()
    cleanup()

    draw({ emojiDisabled: true })
    expect((screen.getByTitle('Эмодзи, GIF и стикеры') as HTMLButtonElement).disabled).toBe(true)
  })
})
