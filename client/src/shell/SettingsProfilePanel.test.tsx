// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SettingsProfilePanel from './SettingsProfilePanel'

const controls = vi.hoisted(() => ({
  changeDisplayName: vi.fn(async () => ({ user: { id: 'me', username: 'me', displayName: 'Новое имя' } })),
  changeBio: vi.fn(async () => ({ user: { id: 'me', username: 'me' } })),
  setStatus: vi.fn(async () => {}),
  onUserUpdate: vi.fn()
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({
    user: { id: 'me', username: 'me-login', displayName: 'Старое имя', bio: '' },
    token: 'local-test',
    onUserUpdate: controls.onUserUpdate
  })
}))
vi.mock('../app/AppData', () => ({
  useAppData: () => ({ statusOf: () => '', setStatus: controls.setStatus })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    changeDisplayName: controls.changeDisplayName,
    changeBio: controls.changeBio,
    uploadFile: vi.fn(),
    setAvatar: vi.fn()
  }
}))

beforeEach(() => {
  controls.changeDisplayName.mockClear()
  controls.changeBio.mockClear()
  controls.setStatus.mockClear()
  controls.onUserUpdate.mockClear()
})

afterEach(cleanup)

describe('SettingsProfilePanel', () => {
  it('кнопка сохранения неактивна без изменений и сохраняет только изменённое', async () => {
    render(<SettingsProfilePanel />)
    const save = screen.getByRole('button', { name: 'Сохранить изменения' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('Отображаемое имя'), { target: { value: '  Новое имя  ' } })
    expect(save.disabled).toBe(false)

    fireEvent.click(save)
    await waitFor(() => expect(controls.changeDisplayName).toHaveBeenCalledWith('Новое имя', 'local-test'))
    expect(controls.changeBio).not.toHaveBeenCalled()
    expect(controls.setStatus).not.toHaveBeenCalled()
    expect(await screen.findByText('Изменения сохранены ✓')).toBeTruthy()
  })

  it('плитка пресета ставит статус в поле', () => {
    render(<SettingsProfilePanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Играю' }))
    const status = screen.getByLabelText('Статус') as HTMLInputElement
    expect(status.value).toBe('🎮 Играю')
  })
})
