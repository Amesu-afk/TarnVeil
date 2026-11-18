// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import ConversationPreview from './ConversationPreview'
import type { Conversation } from '../../app/AppData'

// Строка «что было последним» — единственное место, где пропущенный звонок превращается
// в текст. У системной отметки content пустой, поэтому без разбора вида записи человек
// увидел бы в списке диалогов прочерк и решил, что ему никто не звонил.

const base: Conversation = {
  user: { id: 'u1', username: 'anna', displayName: null, avatarUrl: null },
  thread: 'main',
  lastMessageId: 'm1',
  lastContent: '',
  lastAt: new Date('2026-08-09T12:00:00Z').toISOString(),
}

describe('превью последнего в диалоге', () => {
  it('пропущенный звонок подписан словами, а не пустотой', () => {
    render(<ConversationPreview convo={{ ...base, lastKind: 'missed_call' }} />)
    expect(screen.getByText('Пропущенный звонок')).toBeTruthy()
  })

  it('обычное сообщение показывается как есть', () => {
    render(<ConversationPreview convo={{ ...base, lastContent: 'привет', lastKind: 'text' }} />)
    expect(screen.getByText('привет')).toBeTruthy()
  })

  it('старый сервер без поля вида записи ничего не ломает', () => {
    const { container } = render(<ConversationPreview convo={{ ...base, lastContent: 'привет' }} />)
    expect(container.textContent).toBe('привет')
  })

  it('вложение без текста подписывается типом файла', () => {
    const { container } = render(
      <ConversationPreview
        convo={{ ...base, lastAttachmentUrl: '/uploads/a.png', lastAttachmentName: 'a.png', lastAttachmentType: 'image/png' }}
      />
    )
    expect(container.textContent).toBe('Изображение')
  })

  it('совсем пустой диалог — прочерк, а не пустая строка', () => {
    const { container } = render(<ConversationPreview convo={base} />)
    expect(container.textContent).toBe('—')
  })
})
