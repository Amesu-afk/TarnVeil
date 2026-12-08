// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import SettingsUpdatesPanel, { type UpdateStateView } from './SettingsUpdatesPanel'

const platform = vi.hoisted(() => ({ desktop: true }))

vi.mock('../lib/net/api', () => ({
  get IS_DESKTOP() { return platform.desktop },
}))

afterEach(cleanup)
beforeEach(() => {
  platform.desktop = true
})

const view = (overrides: Partial<UpdateStateView> = {}): UpdateStateView => ({
  supported: true,
  checking: false,
  installing: false,
  installedVersion: '4.0.6',
  progress: null,
  ...overrides
})

describe('SettingsUpdatesPanel', () => {
  it('на десктопе показывает версию Windows и зовёт проверку', () => {
    const onCheckDesktop = vi.fn()
    render(
      <SettingsUpdatesPanel
        desktopUpdate={view()}
        androidUpdate={view()}
        updateMessage=""
        onCheckDesktop={onCheckDesktop}
        onCheckAndroid={vi.fn()}
        onOpenAbout={vi.fn()}
      />
    )
    expect(screen.getByText('Установлена версия 4.0.6')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }))
    expect(onCheckDesktop).toHaveBeenCalledTimes(1)
  })

  it('вне десктопа показывает карточку Android, неподдерживаемая сборка блокирует кнопку', () => {
    platform.desktop = false
    render(
      <SettingsUpdatesPanel
        desktopUpdate={view()}
        androidUpdate={view({ supported: false, installedVersion: null })}
        updateMessage="Не удалось проверить обновления. Повторите позже."
        onCheckDesktop={vi.fn()}
        onCheckAndroid={vi.fn()}
        onOpenAbout={vi.fn()}
      />
    )
    expect(screen.getByText('Проверка версии приложения')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Проверить обновления' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Не удалось проверить обновления. Повторите позже.')).toBeTruthy()
  })
})
