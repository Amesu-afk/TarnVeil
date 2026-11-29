// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SecretKeySetupModal from './SecretKeySetupModal'
import { SecretKeyExistsError, SecretSetupResumeError } from '../lib/crypto/e2ee'

const controls = vi.hoisted(() => ({
  prepare: vi.fn(),
  commit: vi.fn(),
  restore: vi.fn(),
}))
vi.mock('../lib/crypto/e2ee', () => ({
  extractRecoveryCode: vi.fn(),
  SecretKeyExistsError: class SecretKeyExistsError extends Error {},
  SecretSetupResumeError: class SecretSetupResumeError extends Error {},
  prepareSecretKeys: controls.prepare,
  commitSecretKeys: controls.commit,
  restoreSecretKeys: controls.restore,
  secretRecoveryCodeFileContents: vi.fn(() => 'file'),
  secureStorage: vi.fn(() => null),
}))

const CODE = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE'
const PASSWORD = 'Current-Password!'
beforeEach(() => {
  controls.prepare.mockReset().mockResolvedValue({ recoveryCode: CODE })
  controls.commit.mockReset().mockResolvedValue(undefined)
  controls.restore.mockReset().mockResolvedValue(undefined)
})
afterEach(() => cleanup())

function open(onReady = vi.fn()) {
  render(
    <SecretKeySetupModal
      mode="create"
      username="alice"
      peerName="bob"
      onClose={vi.fn()}
      onReady={onReady}
    />
  )
  return onReady
}

async function prepareAndSave() {
  fireEvent.click(screen.getByRole('button', { name: 'Создать ключ' }))
  expect(await screen.findByText(CODE)).toBeTruthy()
  expect(controls.commit).not.toHaveBeenCalled()
  const publish = screen.getByRole('button', { name: 'Опубликовать ключ' }) as HTMLButtonElement
  expect(publish.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox'))
  const password = screen.getByLabelText('Текущий пароль')
  expect(publish.disabled).toBe(true)
  fireEvent.change(password, { target: { value: PASSWORD } })
  expect(publish.disabled).toBe(false)
  return publish
}

describe('двухфазная настройка secret keys в UI', () => {
  it('сначала показывает код и требует сохранение, затем публикует', async () => {
    const onReady = open()
    const publish = await prepareAndSave()
    expect(publish.disabled).toBe(false)

    fireEvent.click(publish)
    await waitFor(() => expect(controls.commit).toHaveBeenCalledTimes(1))
    expect(controls.commit).toHaveBeenCalledWith(PASSWORD)
    expect((screen.getByLabelText('Текущий пароль') as HTMLInputElement).value).toBe('')
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
  })

  it('не публикует ключ без текущего пароля', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Создать ключ' }))
    expect(await screen.findByText(CODE)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    const publish = screen.getByRole('button', { name: 'Опубликовать ключ' }) as HTMLButtonElement
    expect(publish.disabled).toBe(true)
    fireEvent.click(publish)
    expect(controls.commit).not.toHaveBeenCalled()
  })

  it('при ошибке публикации сохраняет тот же код и позволяет retry', async () => {
    controls.commit.mockRejectedValueOnce(new Error('Сервер недоступен'))
    const onReady = open()
    const publish = await prepareAndSave()
    fireEvent.click(publish)

    expect(await screen.findByText('Сервер недоступен')).toBeTruthy()
    expect(screen.getByText(CODE)).toBeTruthy()
    expect(controls.prepare).toHaveBeenCalledTimes(1)
    expect((screen.getByLabelText('Текущий пароль') as HTMLInputElement).value).toBe('')
    const retry = screen.getByRole('button', { name: 'Повторить публикацию' }) as HTMLButtonElement
    expect(retry.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: PASSWORD } })
    fireEvent.click(retry)
    await waitFor(() => expect(controls.commit).toHaveBeenCalledTimes(2))
    expect(controls.commit).toHaveBeenNthCalledWith(2, PASSWORD)
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(screen.getByText(CODE)).toBeTruthy()
  })

  it('после reload запрашивает сохранённый код и возвращается к той же публикации', async () => {
    controls.prepare.mockRejectedValueOnce(new SecretSetupResumeError())
    const onReady = open()
    fireEvent.click(screen.getByRole('button', { name: 'Создать ключ' }))

    const input = await screen.findByLabelText('Сохранённый код восстановления')
    fireEvent.change(input, { target: { value: CODE } })
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить подготовку' }))

    expect(await screen.findByText(CODE)).toBeTruthy()
    expect(controls.prepare).toHaveBeenNthCalledWith(2, CODE)
    const publish = screen.getByRole('button', { name: 'Опубликовать ключ' }) as HTMLButtonElement
    expect(publish.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(publish.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: PASSWORD } })
    fireEvent.click(publish)
    await waitFor(() => expect(controls.commit).toHaveBeenCalledWith(PASSWORD))
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
  })

  it('показывает понятную ошибку неверного сохранённого код и оставляет ввод для повтора', async () => {
    controls.prepare
      .mockRejectedValueOnce(new SecretSetupResumeError())
      .mockRejectedValueOnce(new Error('Сохранённый код не подходит к подготовленному ключу секретных чатов'))
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Создать ключ' }))
    const input = await screen.findByLabelText('Сохранённый код восстановления')
    fireEvent.change(input, { target: { value: 'zzzzz-zzzzz-zzzzz-zzzzz-zzzzz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить подготовку' }))

    expect(await screen.findByText('Сохранённый код не подходит к подготовленному ключу секретных чатов')).toBeTruthy()
    expect(screen.getByLabelText('Сохранённый код восстановления')).toBe(input)
    expect(screen.queryByRole('button', { name: 'Опубликовать ключ' })).toBeNull()
    expect(controls.commit).not.toHaveBeenCalled()
  })

  it('при secret_key_exists с другим ключом переключает на восстановление', async () => {
    controls.commit.mockRejectedValue(new SecretKeyExistsError())
    const onReady = open()
    const publish = await prepareAndSave()
    fireEvent.click(publish)

    expect(await screen.findByText(/На сервере уже создан другой ключ/)).toBeTruthy()
    expect(screen.queryByText(CODE)).toBeNull()
    expect(screen.getByRole('button', { name: 'Восстановить' })).toBeTruthy()
    expect(onReady).not.toHaveBeenCalled()
  })
})
