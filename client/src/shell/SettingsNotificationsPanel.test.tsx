// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import SettingsNotificationsPanel from './SettingsNotificationsPanel'

afterEach(cleanup)

describe('SettingsNotificationsPanel', () => {
  it('по умолчанию уведомления включены, DnD выключен', () => {
    render(<SettingsNotificationsPanel user={{}} onToggle={() => {}} />)
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((b) => b.checked)).toEqual([true, true, true, true, false])
  })

  it('переключение зовёт обработчик с ключом настройки', () => {
    const onToggle = vi.fn()
    render(<SettingsNotificationsPanel user={{ notifyDm: true }} onToggle={onToggle} />)
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    expect(onToggle).toHaveBeenCalledWith('notifyDm')
  })
})
