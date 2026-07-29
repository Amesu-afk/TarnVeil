// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ParticipantMuteButton, ParticipantVolumeButton } from './Voice'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ParticipantMuteButton', () => {
  it('заглушает участника только для текущего пользователя', () => {
    const onMutedChange = vi.fn()

    render(
      <ParticipantMuteButton
        name="Алиса"
        muted={false}
        onMutedChange={onMutedChange}
      />
    )

    const button = screen.getByRole('button', { name: 'Заглушить Алиса для меня' })
    expect(button.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(button)

    expect(onMutedChange).toHaveBeenCalledWith(true)
  })

  it('включает звук участника обратно', () => {
    const onMutedChange = vi.fn()

    render(
      <ParticipantMuteButton
        name="Алиса"
        muted
        onMutedChange={onMutedChange}
      />
    )

    const button = screen.getByRole('button', { name: 'Включить звук Алиса' })
    expect(button.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(button)

    expect(onMutedChange).toHaveBeenCalledWith(false)
  })
})

describe('ParticipantVolumeButton', () => {
  it('открывает настройку громкости участника', () => {
    const onOpen = vi.fn()

    render(<ParticipantVolumeButton name="Алиса" onOpen={onOpen} />)

    const button = screen.getByRole('button', { name: 'Настроить громкость Алиса' })
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 50,
      width: 40,
      height: 40,
      top: 50,
      right: 140,
      bottom: 90,
      left: 100,
      toJSON: () => ({}),
    })

    fireEvent.click(button)

    expect(onOpen).toHaveBeenCalledWith(140, 96)
  })
})
