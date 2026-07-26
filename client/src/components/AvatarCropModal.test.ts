import { describe, expect, it } from 'vitest'
import { getImagePlacement } from './AvatarCropModal'

describe('getImagePlacement', () => {
  it('centers and crops a landscape avatar', () => {
    const placement = getImagePlacement(
      { width: 1200, height: 800 },
      'avatar',
      'cover',
      1,
      { x: 50, y: 50 },
    )

    expect(placement.renderedWidth).toBeCloseTo(1.5)
    expect(placement.renderedHeight).toBeCloseTo(1)
    expect(placement.left).toBeCloseTo(-0.25)
    expect(placement.top).toBeCloseTo(0)
  })

  it('keeps a portrait banner fully visible in contain mode', () => {
    const placement = getImagePlacement(
      { width: 400, height: 800 },
      'banner',
      'contain',
      1,
      { x: 50, y: 50 },
    )

    expect(placement.renderedWidth).toBeCloseTo(0.5)
    expect(placement.renderedHeight).toBeCloseTo(1)
    expect(placement.left).toBeCloseTo(1.25)
    expect(placement.top).toBeCloseTo(0)
  })

  it('fills a wide banner and follows the selected vertical position', () => {
    const top = getImagePlacement(
      { width: 400, height: 800 },
      'banner',
      'cover',
      1,
      { x: 50, y: 0 },
    )
    const bottom = getImagePlacement(
      { width: 400, height: 800 },
      'banner',
      'cover',
      1,
      { x: 50, y: 100 },
    )

    expect(top.renderedWidth).toBeCloseTo(3)
    expect(top.renderedHeight).toBeCloseTo(6)
    expect(top.top).toBeCloseTo(0)
    expect(bottom.top).toBeCloseTo(-5)
  })

  it('stretches the complete image into the banner without cropping', () => {
    const placement = getImagePlacement(
      { width: 400, height: 800 },
      'banner',
      'stretch',
      1,
      { x: 0, y: 100 },
    )

    expect(placement.renderedWidth).toBe(3)
    expect(placement.renderedHeight).toBe(1)
    expect(placement.left).toBe(0)
    expect(placement.top).toBe(0)
  })
})
