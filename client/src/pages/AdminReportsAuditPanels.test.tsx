// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import AdminReportsPanel, { type ReportItem } from './AdminReportsPanel'
import AdminAuditPanel, { type AuditItem } from './AdminAuditPanel'

afterEach(cleanup)

const report: ReportItem = {
  id: 'r1',
  targetType: 'post',
  targetId: '123456789',
  reason: 'спам',
  resolved: false,
  createdAt: new Date().toISOString(),
  contentSnapshot: 'реклама',
  authorNameSnapshot: 'Автор',
  reporter: { id: 'u1', username: 'reporter1' },
  targetUser: { id: 'u2', username: 'badguy' }
}

const auditItem: AuditItem = {
  id: 'a1',
  adminName: 'root',
  action: 'ban',
  targetType: 'user',
  targetId: 'u2',
  targetName: 'badguy',
  details: 'причина бана',
  createdAt: new Date().toISOString()
}

describe('AdminReportsPanel', () => {
  it('показывает жалобу с человеческими подписями и зовёт закрытие', () => {
    const onResolve = vi.fn()
    render(<AdminReportsPanel reports={[report]} onResolve={onResolve} />)
    expect(screen.getByText(/Сообщение в текстовом канале/)).toBeTruthy()
    expect(screen.getByText('«спам»')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(onResolve).toHaveBeenCalledWith('r1')
  })

  it('пустой список — дружелюбное пустое состояние', () => {
    render(<AdminReportsPanel reports={[]} onResolve={() => {}} />)
    expect(screen.getByText(/Открытых жалоб нет/)).toBeTruthy()
  })
})

describe('AdminAuditPanel', () => {
  it('показывает действие журнала человеческой подписью', () => {
    render(<AdminAuditPanel audit={[auditItem]} />)
    expect(screen.getByText(/Бан/)).toBeTruthy()
    expect(screen.getByText('причина бана')).toBeTruthy()
  })

  it('пустой журнал — пустое состояние', () => {
    render(<AdminAuditPanel audit={[]} />)
    expect(screen.getByText('Действий пока нет')).toBeTruthy()
  })
})
