// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminBanModal from './AdminBanModal'

const controls = vi.hoisted(() => ({
  ban: vi.fn(async () => ({ bannedUntil: '2026-12-20T00:00:00.000Z' }))
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ token: 'local-test' })
}))
vi.mock('../lib/net/api', () => ({
  api: { adminBanUser: controls.ban }
}))

beforeEach(() => {
  controls.ban.mockClear()
})

afterEach(cleanup)

describe('AdminBanModal', () => {
  it('банит с причиной и сроком и закрывается через onBanned', async () => {
    const onBanned = vi.fn()
    const onClose = vi.fn()
    render(
      <AdminBanModal
        target={{ id: 'u2', username: 'badguy', displayName: 'Плохой Парень', createdAt: '' }}
        onClose={onClose}
        onBanned={onBanned}
        onError={() => {}}
      />
    )
    fireEvent.change(screen.getByPlaceholderText(/спам/), { target: { value: ' спам ' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Забанить' }))

    await waitFor(() => expect(controls.ban).toHaveBeenCalledWith('u2', 'спам', 7, 'local-test'))
    expect(onBanned).toHaveBeenCalledWith('u2', '2026-12-20T00:00:00.000Z', 'спам')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
