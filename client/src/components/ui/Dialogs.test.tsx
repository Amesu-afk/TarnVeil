// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { confirmDialog, DialogProvider, promptDialog } from './Dialogs'

afterEach(cleanup)

function Trigger({ onResult }: { onResult: (value: unknown) => void }) {
  return (
    <>
      <button onClick={async () => onResult(await confirmDialog({ title: 'Удалить?', message: 'Точно?', confirmLabel: 'Удалить', danger: true }))}>
        ask-confirm
      </button>
      <button onClick={async () => onResult(await promptDialog({ title: 'Переименовать', label: 'Имя', defaultValue: 'x' }))}>
        ask-prompt
      </button>
    </>
  )
}

function draw() {
  let result: unknown
  render(
    <DialogProvider>
      <Trigger onResult={(value) => { result = value }} />
    </DialogProvider>
  )
  return () => result
}

describe('диалоги вместо нативных prompt/confirm', () => {
  it('confirm возвращает true на подтверждении и false на отмене', async () => {
    const result = draw()
    fireEvent.click(screen.getByText('ask-confirm'))
    expect(await screen.findByText('Удалить?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(result()).toBe(true))

    fireEvent.click(screen.getByText('ask-confirm'))
    fireEvent.click(await screen.findByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(result()).toBe(false))
  })

  it('prompt отдаёт введённый текст по Enter', async () => {
    const result = draw()
    fireEvent.click(screen.getByText('ask-prompt'))
    const input = await screen.findByLabelText('Имя') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Анна' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(result()).toBe('Анна'))
  })

  it('Escape отменяет prompt как null', async () => {
    const result = draw()
    fireEvent.click(screen.getByText('ask-prompt'))
    await screen.findByLabelText('Имя')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(result()).toBe(null))
  })
})
