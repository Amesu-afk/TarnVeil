// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ThemePicker from './ThemePicker'

afterEach(cleanup)

describe('ThemePicker', () => {
  it('открывает меню и закрывает по Escape', () => {
    render(<ThemePicker />)
    fireEvent.click(screen.getByLabelText('Цвет оформления'))
    expect(screen.getByText('Режим')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('Режим')).toBeNull()
  })
})
