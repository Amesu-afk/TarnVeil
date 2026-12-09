// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import AdminUsersPanel, { type AdminUser } from './AdminUsersPanel'

afterEach(cleanup)

const bannedUser: AdminUser = {
  id: 'u1',
  username: 'badguy',
  displayName: 'Плохой Парень',
  avatarUrl: null,
  createdAt: new Date().toISOString(),
  bannedAt: new Date().toISOString(),
  bannedUntil: null,
  bannedReason: 'спам',
  hasEscrowBackup: false,
  hasRecoveryCode: false,
  _count: { messages: 3, ownedServers: 1, memberships: 1 }
}

function draw(overrides: Partial<Parameters<typeof AdminUsersPanel>[0]> = {}) {
  const props = {
    users: [bannedUser],
    q: '',
    onQueryChange: vi.fn(),
    onlyKeyless: false,
    onToggleKeyless: vi.fn(),
    keylessCount: 0,
    usersNextOffset: null,
    usersLoading: false,
    onLoadMore: vi.fn(),
    onBan: vi.fn(),
    onUnban: vi.fn(),
    onDelete: vi.fn(),
    onOpenAccess: vi.fn(),
    lastSeenLabel: () => 'был(а) недавно',
    ...overrides
  }
  render(<AdminUsersPanel {...props} />)
  return props
}

describe('AdminUsersPanel', () => {
  it('показывает забаненного с бейджами и зовёт разбан', () => {
    const props = draw()
    expect(screen.getByText('бан')).toBeTruthy()
    expect(screen.getByText('без копии ключа')).toBeTruthy()
    expect(screen.getByText(/спам/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Разбанить' }))
    expect(props.onUnban).toHaveBeenCalledWith(bannedUser)
  })

  it('поиск и подгрузка страниц уходят в колбэки родителя', () => {
    const props = draw({ usersNextOffset: 100 })
    fireEvent.change(screen.getByPlaceholderText('Поиск по имени или логину'), { target: { value: 'anna' } })
    expect(props.onQueryChange).toHaveBeenCalledWith('anna')
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(props.onLoadMore).toHaveBeenCalledTimes(1)
  })

  it('админа не показывает действия', () => {
    draw({ users: [{ ...bannedUser, id: 'a1', isAdmin: true, bannedAt: null }] })
    expect(screen.queryByRole('button', { name: 'Бан' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Удалить' })).toBeNull()
  })
})
