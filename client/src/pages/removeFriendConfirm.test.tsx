// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { PersonUser } from '../app/AppData'

// Удаление друга безвозвратно стирает переписку У ОБОИХ (server/src/lib/dmCleanup.ts).
// Кнопка «Удалить из друзей» есть на пяти экранах, и раньше предупреждала об этом
// ровно одна из них — в остальных человек соглашался, не зная, что стирает чужую
// историю. Поэтому здесь проверяется не текст (он живёт в relationshipPrompts.test.ts),
// а поведение каждой кнопки: спросили ли вообще, сказали ли про безвозвратность
// и про второго участника, и — главное — что отказ действительно отменяет удаление.

const anna: PersonUser = { id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }
const me = { id: 'u1', username: 'me', displayName: 'Я', avatarUrl: null, isAdmin: false }

const removeFriend = vi.fn(async () => ({ ok: true }))
const community = {
  id: 's1',
  name: 'Клуб',
  ownerId: 'u1',
  channels: [],
  categories: [],
  members: [{ ...anna, role: 'member' }, { ...me, role: 'owner' }],
}

vi.mock('../app/AppData', () => ({
  useAppData: () => ({
    friends: [anna],
    online: new Set<string>(),
    favorites: new Set<string>(),
    incoming: [],
    outgoing: [],
    nicknames: {},
    servers: [],
    conversations: [],
    nameOf: (u: PersonUser) => u.displayName || u.username,
    statusOf: () => null,
    removeFriend,
    addFriend: vi.fn(),
    toggleFavorite: vi.fn(),
    acceptRequest: vi.fn(),
    declineRequest: vi.fn(),
    setFriendNickname: vi.fn(),
    reloadServers: vi.fn(),
  }),
  useLastSeenLabel: () => () => 'был(а) недавно',
}))
vi.mock('../app/VoiceProvider', () => ({
  useVoiceCtx: () => ({ startCall: vi.fn(), callPeer: null }),
}))
vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: me, token: 'test-token' }),
}))

const isMobile = { value: false }
// Подменяем ТОЛЬКО useIsMobile: в этом модуле живут и другие хуки (useMobileActionsHost),
// без которых не рисуются секции сообщества.
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => isMobile.value,
}))

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useOutletContext: () => community }
})

import FriendsPage from './FriendsPage'
import Members from './community/Members'
import { UserProfileProvider, useUserProfile } from '../components/ui/UserProfile'

let confirmSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  removeFriend.mockClear()
  isMobile.value = false
  confirmSpy = vi.fn((_message?: string) => false)
  vi.stubGlobal('confirm', confirmSpy)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function draw(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

// Кнопка, открывающая карточку профиля, и кнопка удаления в ней называются на каждом
// экране по-своему — сценарий описывает только этот путь, проверки для всех общие.
const screens: Array<{ name: string; open: () => void; removeLabel: RegExp }> = [
  {
    name: 'список друзей на компьютере',
    open: () => {
      draw(<FriendsPage />)
      fireEvent.click(screen.getByLabelText('Ещё действия с Анна'))
    },
    removeLabel: /Удалить из друзей/,
  },
  {
    name: 'список друзей на телефоне',
    open: () => {
      isMobile.value = true
      draw(<FriendsPage />)
      fireEvent.click(screen.getAllByLabelText('Открыть профиль Анна')[0])
    },
    removeLabel: /^Удалить$/,
  },
  {
    name: 'участники сообщества',
    open: () => {
      draw(<Members />)
      fireEvent.click(screen.getByText('Анна'))
    },
    removeLabel: /Удалить из друзей/,
  },
  {
    name: 'карточка профиля',
    open: () => {
      function Opener() {
        const { openUserProfile } = useUserProfile()
        return (
          <button type="button" onClick={() => openUserProfile(anna)}>
            открыть
          </button>
        )
      }
      draw(
        <UserProfileProvider>
          <Opener />
        </UserProfileProvider>
      )
      fireEvent.click(screen.getByText('открыть'))
    },
    removeLabel: /Удалить из друзей/,
  },
]

describe.each(screens)('«Удалить из друзей» — $name', ({ open, removeLabel }) => {
  it('предупреждает, что переписка исчезнет безвозвратно и у обоих', async () => {
    open()
    fireEvent.click(await screen.findByText(removeLabel))

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
    const asked = String(confirmSpy.mock.calls[0][0])
    expect(asked).toContain('Анна')
    expect(asked).toContain('безвозвратно')
    expect(asked).toContain('и у вас, и у собеседника')
  })

  it('отказ отменяет удаление', async () => {
    open()
    fireEvent.click(await screen.findByText(removeLabel))

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    expect(removeFriend).not.toHaveBeenCalled()
  })

  it('согласие удаляет именно того, кого показали в вопросе', async () => {
    confirmSpy.mockReturnValue(true)
    open()
    fireEvent.click(await screen.findByText(removeLabel))

    await waitFor(() => expect(removeFriend).toHaveBeenCalledWith(anna.id))
  })
})
