// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Modal from '../components/ui/Modal'
import IncomingCall from './IncomingCall'

const state = vi.hoisted(() => ({ incomingCall: null as null | { from: { id: string; username: string } }, ringtoneBlocked: false, retryRingtone: vi.fn(), acceptCall: vi.fn(), declineCall: vi.fn() }))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => state }))
vi.mock('../app/AppData', () => ({ useAppData: () => ({ nameOf: (person: { username: string }) => person.username }) }))
beforeEach(() => {
  state.incomingCall = null
  state.ringtoneBlocked = false
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks() })

it('переводит фокус с открытых настроек на вызов, удерживает Tab и возвращает черновик', () => {
  const settingsClose = vi.fn()
  function View() {
    const [incoming, setIncoming] = useState(false)
    state.incomingCall = incoming ? { from: { id: 'peer', username: 'Друг' } } : null
    state.acceptCall.mockImplementation(() => setIncoming(false))
    return <><Modal title="Настройки" onClose={settingsClose} portal><input aria-label="Черновик" defaultValue="Не терять" /><button onClick={() => setIncoming(true)}>Вызов</button></Modal><IncomingCall /></>
  }
  render(<View />)
  const opener = screen.getByRole('button', { name: 'Вызов' })
  opener.focus(); fireEvent.click(opener)
  const incoming = screen.getByRole('dialog', { name: 'Входящий звонок' })
  const decline = within(incoming).getByRole('button', { name: 'Отклонить' })
  const accept = within(incoming).getByRole('button', { name: 'Принять' })
  expect(document.activeElement).toBe(decline)
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(accept)
  fireEvent.mouseDown(incoming.parentElement!)
  expect(state.declineCall).not.toHaveBeenCalled()
  fireEvent.click(accept)
  expect(screen.queryByRole('dialog', { name: 'Входящий звонок' })).toBeNull()
  expect(document.activeElement).toBe(opener)
  expect((screen.getByLabelText('Черновик') as HTMLInputElement).value).toBe('Не терять')
  expect(settingsClose).not.toHaveBeenCalled()
})

it('при заблокированном автоплее предлагает включить звонок одним нажатием', () => {
  state.incomingCall = { from: { id: 'peer', username: 'Друг' } }
  state.ringtoneBlocked = true
  const view = render(<IncomingCall />)
  const hint = screen.getByRole('button', { name: 'Включить звонок' })
  fireEvent.click(hint)
  expect(state.retryRingtone).toHaveBeenCalledTimes(1)

  state.ringtoneBlocked = false
  view.rerender(<IncomingCall />)
  expect(screen.queryByRole('button', { name: 'Включить звонок' })).toBeNull()
})

it('Escape отклоняет только входящий звонок', () => {
  const settingsClose = vi.fn()
  const view = render(<><Modal title="Настройки" onClose={settingsClose} portal><input /></Modal><IncomingCall /></>)
  state.incomingCall = { from: { id: 'peer', username: 'Друг' } }
  view.rerender(<><Modal title="Настройки" onClose={settingsClose} portal><input /></Modal><IncomingCall /></>)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(state.declineCall).toHaveBeenCalledTimes(1)
  expect(settingsClose).not.toHaveBeenCalled()
})
