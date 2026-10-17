// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import VoiceParticipants, { type VoiceParticipantRow } from './VoiceParticipants'

const rows: VoiceParticipantRow[] = Array.from({ length: 8 }, (_, index) => ({
  participant: { identity: `id-${index}`, username: `user-${index}`, name: `Участник ${index}`, avatarUrl: null, isLocal: index === 0, micMuted: index === 2 },
  name: `Участник ${index}`, profile: { id: `user-${index}`, username: `user-${index}` },
  isOwner: index === 0, speaking: index === 1, micMuted: index === 2, mutedLocally: index === 3,
  screen: index < 3 ? { id: `screen-${index}`, identity: `user-${index}`, isLocal: index === 0, source: 'screen', track: {} as NonNullable<VoiceParticipantRow['screen']>['track'] } : undefined,
}))
const onAudioMenu = vi.fn(), onProfile = vi.fn(), onSelectScreen = vi.fn()
function draw() { return render(<VoiceParticipants rows={rows} selectedScreenId="screen-1" onAudioMenu={onAudioMenu} onProfile={onProfile} onSelectScreen={onSelectScreen} />) }
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('компактный список голосовой комнаты', () => {
  it('показывает восемь строк без повторения собственных кнопок управления', () => {
    draw()
    expect(screen.getAllByRole('listitem')).toHaveLength(8)
    expect(screen.queryByRole('button', { name: 'Выключить микрофон' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Остановить демонстрацию' })).toBeNull()
    expect(screen.getAllByRole('button', { name: /Настроить звук/ })).toHaveLength(7)
    expect(within(screen.getAllByRole('listitem')[0]).queryByRole('button', { name: /Настроить звук/ })).toBeNull()
  })
  it('открывает полное меню звука выбранного участника, включая локальный mute', () => {
    draw()
    const button = screen.getByRole('button', { name: 'Настроить звук Участник 3' })
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ right: 280, bottom: 160 } as DOMRect)
    fireEvent.click(button)
    expect(onAudioMenu).toHaveBeenCalledWith({ username: 'user-3', name: 'Участник 3', x: 280, y: 166 })
    expect(onAudioMenu.mock.calls[0][0].volumeOnly).toBeUndefined()
  })
  it('переключает нужную трансляцию и открывает профиль по имени', () => {
    draw()
    expect(screen.getByRole('button', { name: 'Смотреть демонстрацию Участник 1' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Смотреть демонстрацию Участник 2' }))
    expect(onSelectScreen).toHaveBeenCalledWith('screen-2')
    fireEvent.click(screen.getByRole('button', { name: 'Открыть профиль Участник 4' }))
    expect(onProfile).toHaveBeenCalledWith(rows[4].profile)
    expect(screen.getByTitle('Микрофон выключен')).toBeTruthy()
    expect(screen.getByTitle('Звук отключён для вас')).toBeTruthy()
  })
})
