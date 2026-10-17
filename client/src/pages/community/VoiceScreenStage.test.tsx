// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { VoiceScreenStage, VoiceScreenViewer } from './Voice'
import type { CallParticipant, CallVideo } from '../../hooks/useVoice'

const participants: CallParticipant[] = [
  {
    identity: 'participant-alice',
    username: 'alice',
    name: 'Алиса',
    avatarUrl: null,
    isLocal: false,
    micMuted: false,
  },
  {
    identity: 'participant-bob',
    username: 'bob',
    name: 'Боб',
    avatarUrl: null,
    isLocal: false,
    micMuted: false,
  },
]

function makeVideo(id: string, identity: string): CallVideo {
  const track = {
    attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')),
    detach: vi.fn((element?: HTMLMediaElement) => element || []),
  } as CallVideo['track']

  return { id, identity, source: 'screen', isLocal: false, track }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('VoiceScreenStage', () => {
  it('подключает трек только после присоединения и отключает при закрытии просмотра', () => {
    const aliceScreen = makeVideo('screen-alice', 'alice')
    const onClose = vi.fn()
    const onSelectVideo = vi.fn()
    const view = render(
      <VoiceScreenViewer
        videos={[aliceScreen]}
        participants={participants}
        selectedVideoId={null}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )

    expect(aliceScreen.track.attach).not.toHaveBeenCalled()
    view.rerender(
      <VoiceScreenViewer
        videos={[aliceScreen]}
        participants={participants}
        selectedVideoId={aliceScreen.id}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )
    expect(aliceScreen.track.attach).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть просмотр' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    view.rerender(
      <VoiceScreenViewer
        videos={[aliceScreen]}
        participants={participants}
        selectedVideoId={null}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )
    expect(aliceScreen.track.detach).toHaveBeenCalledTimes(1)
  })

  it('снова требует присоединения после завершения всех демонстраций', () => {
    const aliceScreen = makeVideo('screen-alice', 'alice')
    const bobScreen = makeVideo('screen-bob', 'bob')
    const onClose = vi.fn()
    const onSelectVideo = vi.fn()
    const view = render(
      <VoiceScreenViewer
        videos={[aliceScreen]}
        participants={participants}
        selectedVideoId={aliceScreen.id}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )

    view.rerender(
      <VoiceScreenViewer
        videos={[]}
        participants={participants}
        selectedVideoId={null}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )
    view.rerender(
      <VoiceScreenViewer
        videos={[bobScreen]}
        participants={participants}
        selectedVideoId={null}
        onSelectVideo={onSelectVideo}
        onClose={onClose}
      />
    )

    expect(bobScreen.track.attach).not.toHaveBeenCalled()
    expect(screen.queryByText('Экран: Боб')).toBeNull()
  })

  it('переключает активную демонстрацию по карточке предпросмотра', () => {
    const aliceScreen = makeVideo('screen-alice', 'alice')
    const bobScreen = makeVideo('screen-bob', 'bob')

    render(<VoiceScreenStage videos={[aliceScreen, bobScreen]} participants={participants} />)

    expect(screen.getByText('Активная: Алиса')).toBeTruthy()
    expect(screen.getByText('Экран: Алиса')).toBeTruthy()
    expect(bobScreen.track.attach).not.toHaveBeenCalled()

    const bobTab = screen.getByRole('tab', { name: 'Открыть демонстрацию: Боб' })
    fireEvent.click(bobTab)

    expect(bobTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Активная: Боб')).toBeTruthy()
    expect(screen.getByText('Экран: Боб')).toBeTruthy()
    expect(aliceScreen.track.detach).toHaveBeenCalledTimes(2)
    expect(bobScreen.track.attach).toHaveBeenCalledTimes(2)
  })

  it('возвращается к доступной демонстрации, когда выбранная завершилась', () => {
    const aliceScreen = makeVideo('screen-alice', 'alice')
    const bobScreen = makeVideo('screen-bob', 'bob')
    const view = render(<VoiceScreenStage videos={[aliceScreen, bobScreen]} participants={participants} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Открыть демонстрацию: Боб' }))
    view.rerender(<VoiceScreenStage videos={[aliceScreen]} participants={participants} />)

    expect(screen.getByText('Активная: Алиса')).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('не переподключает тот же медиатрек при обновлении снимка участников', () => {
    const aliceScreen = makeVideo('screen-alice', 'alice')
    const view = render(<VoiceScreenStage videos={[aliceScreen]} participants={participants} />)

    expect(aliceScreen.track.attach).toHaveBeenCalledTimes(1)
    expect(aliceScreen.track.detach).not.toHaveBeenCalled()

    view.rerender(<VoiceScreenStage videos={[{ ...aliceScreen }]} participants={[...participants]} />)

    expect(aliceScreen.track.attach).toHaveBeenCalledTimes(1)
    expect(aliceScreen.track.detach).not.toHaveBeenCalled()
  })

  it('не предлагает fullscreen для собственного предпросмотра', () => {
    const localScreen = { ...makeVideo('screen-local', 'alice'), isLocal: true }

    render(<VoiceScreenStage videos={[localScreen]} participants={participants} />)

    expect(screen.getByText('Ваш экран')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Открыть демонстрацию Ваш экран во весь экран' })).toBeNull()
  })
})
