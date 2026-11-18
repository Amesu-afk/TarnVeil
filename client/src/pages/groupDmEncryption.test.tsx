// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { GroupDm } from '../app/AppData'

// Групповая личка НЕ шифруется сквозным шифрованием: сервер хранит сообщения
// зашифрованными своим ключом и может их расшифровать (см. socket/groupDirectMessages.ts).
// В личке один на один на том же месте в шапке стоит замок «шифрование активно» — и
// человек, перешедший оттуда сюда, по умолчанию считает, что защита та же. Поэтому
// состояние обязано быть названо, и названо честно: значок в шапке и текст в сведениях,
// который читается без наведения (на телефоне подсказки по наведению не бывает).

const me = { id: 'u1', username: 'me', displayName: 'Я', avatarUrl: null, isAdmin: false }
const group: GroupDm = {
  id: 'g1',
  name: 'Поход',
  avatarUrl: null,
  ownerId: 'u1',
  members: [me, { id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }],
} as GroupDm

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useParams: () => ({ groupId: 'g1' }) }
})
const appCtx = { user: me, token: 'test-token' }
vi.mock('../app/AppContext', () => ({ useAppCtx: () => appCtx }))
const voiceCtx = { startGroupCall: vi.fn(), callPeer: null }
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => voiceCtx }))
// ОДИН объект на все рендеры: страница держит его поля в зависимостях эффектов, и
// свежие ссылки на каждом рендере уводят её в бесконечный цикл (воркер vitest падает).
const appData = {
  socket: null,
  groupDms: [group],
  friends: [],
  online: new Set<string>(),
  nameOf: (u: { displayName?: string | null; username: string }) => u.displayName || u.username,
  sendGroupDm: vi.fn(),
  editGroupDm: vi.fn(),
  deleteGroupDm: vi.fn(),
  markGroupDmRead: vi.fn(),
  setActiveGroupDm: vi.fn(),
  reloadGroupDms: vi.fn(),
  notifyGroupDmTyping: vi.fn(),
}
vi.mock('../app/AppData', () => ({
  useAppData: () => appData,
  useAppActions: () => appData,
  useGroups: () => ({ groupDms: appData.groupDms, unreadGroupDms: {}, reloadGroupDms: appData.reloadGroupDms }),
  usePresence: () => appData,
}))
const userProfileCtx = { openUserProfile: vi.fn() }
vi.mock('../components/ui/UserProfile', () => ({
  useUserProfile: () => userProfileCtx,
  ProfileAvatar: () => null,
  ProfileName: ({ user }: { user: { username: string } }) => <span>{user.username}</span>,
}))
vi.mock('./MessagesSidebar', () => ({ default: () => null }))
vi.mock('../lib/net/api', () => ({
  api: {
    getGroupDmMessages: vi.fn(async () => ({ messages: [] })),
    listGroupDms: vi.fn(async () => ({ groups: [group] })),
    uploadFile: vi.fn(),
  },
  fileUrl: (u: string) => u,
}))
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}))

import GroupDmPage from './GroupDmPage'
import { api } from '../lib/net/api'

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('вставка скриншотов в групповой чат', () => {
  it.each(['items', 'files'])('прикрепляет картинку из clipboard %s и сохраняет черновик до отправки', async (source) => {
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    vi.mocked(api.uploadFile).mockResolvedValue({ url: '/uploads/image.png', name: screenshot.name, type: screenshot.type, size: screenshot.size })
    render(<MemoryRouter><GroupDmPage /></MemoryRouter>)
    const textarea = screen.getByPlaceholderText('Сообщение в «Поход»') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Подпись к скриншоту' } })

    fireEvent.paste(textarea, {
      clipboardData: {
        files: source === 'files' ? [screenshot] : [],
        items: source === 'items' ? [{ kind: 'file', type: 'image/png', getAsFile: () => screenshot }] : [],
      },
    })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Убрать image.png' })).toBeTruthy())
    expect(api.uploadFile).toHaveBeenCalledExactlyOnceWith(screenshot, 'test-token')
    expect(textarea.value).toBe('Подпись к скриншоту')
    expect(appData.sendGroupDm).not.toHaveBeenCalled()
  })
})

describe('групповая личка честна про шифрование', () => {
  it('в шапке стоит значок «сквозного шифрования нет»', () => {
    render(<MemoryRouter><GroupDmPage /></MemoryRouter>)

    // Подпись доступна и без наведения — её читает скринридер и озвучивает голосовой доступ.
    const badge = screen.getByLabelText(/Сквозного шифрования в группе нет/)
    expect(badge.textContent).toBeDefined()
    expect(badge.getAttribute('title')).toMatch(/может их прочитать/)
  })

  it('в сведениях о группе состояние объяснено словами, а не только подсказкой', () => {
    render(<MemoryRouter><GroupDmPage /></MemoryRouter>)

    const note = screen.getByText(/нет сквозного шифрования/)
    expect(note.textContent).toMatch(/ключ хранится там же/)
    // Обещать сквозное шифрование там, где его нет, нельзя ни одним словом.
    expect(note.textContent).not.toMatch(/в группе.*шифруется на вашем устройстве/)
  })

  it('замок закрытым не рисуется — он обещал бы защиту, которой нет', () => {
    const { container } = render(<MemoryRouter><GroupDmPage /></MemoryRouter>)

    const badge = container.querySelector('.ms-e2e')
    expect(badge?.className).toContain('server-only')
    expect(badge?.className).not.toContain('active')
  })
})
