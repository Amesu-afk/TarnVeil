// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import Skeleton from './Skeleton'

describe('Skeleton', () => {
  it('рисует заглушку нужного размера и скрывает её от скринридера', () => {
    const { container } = render(<Skeleton width={120} height={8} radius={4} />)
    const element = container.querySelector('.ui-skeleton') as HTMLElement
    expect(element.getAttribute('aria-hidden')).toBe('true')
    expect(element.style.width).toBe('120px')
    expect(element.style.height).toBe('8px')
    expect(element.style.borderRadius).toBe('4px')
  })
})
