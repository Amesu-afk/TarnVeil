// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DmInfoPanel from './DmInfoPanel'
import type { DMMessage, PersonUser } from '../../app/AppData'

afterEach(cleanup)

const peer: PersonUser = { id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }
const pinned: DMMessage = {
  id: 'm1',
  content: 'закреплённый текст',
  createdAt: new Date().toISOString(),
  senderId: 'u2',
  sender: peer
}

function draw(overrides: Partial<Parameters<typeof DmInfoPanel>[0]> = {}) {
  const props = {
    peer,
    userId: 'u2',
    peerName: 'Анна',
    statusLabel: 'в сети',
    isOnline: true,
    isFriend: true,
    nickname: '',
    onNicknameChange: vi.fn(),
    pinnedMsgs: [pinned],
    membersMap: new Map(),
    nameOf: (u?: { displayName?: string | null; username?: string } | null) => u?.displayName || u?.username || '',
    onScrollToMessage: vi.fn(),
    onTogglePin: vi.fn(),
    commonServers: [{ id: 's1', name: 'Клуб' }],
    onOpenServer: vi.fn(),
    mediaItems: [],
    loadAllMedia: vi.fn(async () => []),
    ...overrides
  }
  render(<DmInfoPanel {...props} />)
  return props
}

describe('DmInfoPanel', () => {
  it('показывает собеседника, закреплённое и общие сообщества', () => {
    const props = draw()
    expect(screen.getByText('Анна')).toBeTruthy()
    expect(screen.getByText('закреплённый текст')).toBeTruthy()

    fireEvent.click(screen.getByTitle('Перейти к сообщению'))
    expect(props.onScrollToMessage).toHaveBeenCalledWith('m1')

    fireEvent.click(screen.getByTitle('Открепить'))
    expect(props.onTogglePin).toHaveBeenCalledWith(pinned)

    fireEvent.click(screen.getByText('Клуб'))
    expect(props.onOpenServer).toHaveBeenCalledWith('s1')
  })

  it('ник друга уходит в onNicknameChange, а не другу', () => {
    const props = draw()
    fireEvent.change(screen.getByPlaceholderText('Как отображать этого друга'), { target: { value: 'Аня' } })
    expect(props.onNicknameChange).toHaveBeenCalledWith('Аня')
  })
})
