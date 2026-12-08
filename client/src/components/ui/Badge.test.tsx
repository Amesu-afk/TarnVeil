// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import Badge from './Badge'

describe('Badge', () => {
  it('применяет тон и сохраняет внешний класс', () => {
    render(<Badge tone="brand" className="hm-unread">3</Badge>)
    const badge = screen.getByText('3')
    expect(badge.className).toContain('ui-badge')
    expect(badge.className).toContain('ui-badge-brand')
    expect(badge.className).toContain('hm-unread')
  })

  it('по умолчанию нейтральный', () => {
    render(<Badge>99+</Badge>)
    expect(screen.getByText('99+').className).toContain('ui-badge-neutral')
  })
})
