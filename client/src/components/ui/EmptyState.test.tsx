// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import EmptyState from './EmptyState'

describe('EmptyState', () => {
  it('показывает иконку, заголовок, пояснение и действие', () => {
    render(
      <EmptyState
        icon="👋"
        title="Друзей пока нет"
        text="Добавьте кого-нибудь по логину"
        action={<button>Добавить друга</button>}
      />
    )
    expect(screen.getByText('Друзей пока нет')).toBeTruthy()
    expect(screen.getByText('Добавьте кого-нибудь по логину')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Добавить друга' })).toBeTruthy()
    // Иконка декоративная: скринридер её не читает.
    expect(screen.getByText('👋').getAttribute('aria-hidden')).toBe('true')
  })
})
