// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminAccessRecoveryModal from './AdminAccessRecoveryModal'
import type { AdminUser } from './AdminUsersPanel'

const controls = vi.hoisted(() => ({
  resetPassword: vi.fn(async () => ({ escrowEncPrivKey: null, mediaRevocationPending: false }))
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ token: 'local-test' })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    adminKeyBackup: vi.fn(async () => ({
      escrowEncPrivKey: 'sealed-backup',
      hasOwnRecoveryCode: false,
      retired: [],
      adminRecoveryCodeSealed: null
    })),
    adminResetPassword: controls.resetPassword,
    adminRestoreKey: vi.fn(async () => ({})),
    adminIssueRecovery: vi.fn(async () => ({}))
  },
  ApiError: class ApiError extends Error {}
}))
vi.mock('../lib/crypto/escrowStore', () => ({
  escrowStoreAvailable: vi.fn(async () => false),
  loadEscrowKey: vi.fn(async () => null),
  saveEscrowKey: vi.fn(async () => false),
  forgetEscrowKey: vi.fn(async () => {})
}))

const target: AdminUser = {
  id: 'u2',
  username: 'badguy',
  displayName: 'Плохой Парень',
  createdAt: new Date().toISOString()
}

beforeEach(() => {
  controls.resetPassword.mockClear()
})

afterEach(cleanup)

describe('AdminAccessRecoveryModal', () => {
  it('показывает выбор сценария по состоянию ключей', async () => {
    render(
      <AdminAccessRecoveryModal target={target} onClose={() => {}} onUserReset={() => {}} onAuditEntry={() => {}} />
    )
    expect(await screen.findByText(/копия ключа переписки: есть/)).toBeTruthy()
    expect(screen.getByText('Сбросить пароль и вернуть переписку')).toBeTruthy()
  })

  it('сброс без резервной копии у пользователя помечает его и объясняет пропуск возврата ключа', async () => {
    const onUserReset = vi.fn()
    render(
      <AdminAccessRecoveryModal target={target} onClose={() => {}} onUserReset={onUserReset} onAuditEntry={() => {}} />
    )
    await screen.findByText(/копия ключа переписки: есть/)
    fireEvent.click(screen.getByText('Сбросить пароль и вернуть переписку'))
    fireEvent.click(screen.getByRole('button', { name: 'Установить временный пароль' }))

    await waitFor(() => expect(controls.resetPassword).toHaveBeenCalledWith('u2', expect.any(String), 'local-test', false))
    expect(onUserReset).toHaveBeenCalledWith('u2')
    expect(await screen.findByText(/У пользователя нет резервной копии ключа/)).toBeTruthy()
  })
})
