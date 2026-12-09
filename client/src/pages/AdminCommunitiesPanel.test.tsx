// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import AdminCommunitiesPanel from './AdminCommunitiesPanel'
import type { AdminServer } from '../lib/net/api'

afterEach(cleanup)

const server: AdminServer = {
  id: 's1',
  name: 'Клуб',
  avatarUrl: null,
  createdAt: new Date().toISOString(),
  ownerName: 'owner1',
  memberCount: 12,
  discussionCount: 3,
  isOfficial: true
}

describe('AdminCommunitiesPanel', () => {
  it('показывает официальное сообщество с бейджем и зовёт переключение', () => {
    const onToggleOfficial = vi.fn()
    render(<AdminCommunitiesPanel servers={[server]} officialBusy={null} onToggleOfficial={onToggleOfficial} />)
    expect(screen.getByText('официальное')).toBeTruthy()
    expect(screen.getByText(/12 участников/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onToggleOfficial).toHaveBeenCalledWith(server)
  })

  it('пустой список — пустое состояние', () => {
    render(<AdminCommunitiesPanel servers={[]} officialBusy={null} onToggleOfficial={() => {}} />)
    expect(screen.getByText('Сообществ пока нет')).toBeTruthy()
  })
})
