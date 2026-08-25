import { describe, expect, it } from 'vitest'
import {
  CLICK_SUPPRESSION_V2_MODE_STORAGE_KEY,
  clickSuppressionV2ModeFromStorage,
  setClickSuppressionV2Mode,
} from './clickSuppressor'

describe('ClickSuppressorV2 experiment selection', () => {
  it('keeps full repair as the default', () => {
    expect(clickSuppressionV2ModeFromStorage(null)).toBe('full')
  })

  it('enables quiet-only only for the exact opt-in value', () => {
    const storage = {
      getItem: (key: string) => key === CLICK_SUPPRESSION_V2_MODE_STORAGE_KEY
        ? 'quiet-only'
        : null,
    }
    expect(clickSuppressionV2ModeFromStorage(storage)).toBe('quiet-only')
    expect(clickSuppressionV2ModeFromStorage({ getItem: () => 'full' })).toBe('full')
    expect(clickSuppressionV2ModeFromStorage({ getItem: () => 'garbage' })).toBe('full')
  })

  it('fails closed to production mode when storage is unavailable', () => {
    expect(clickSuppressionV2ModeFromStorage({
      getItem: () => { throw new Error('blocked') },
    })).toBe('full')
  })

  it('stores an explicit A/B choice for the next capture graph', () => {
    const written: Array<[string, string]> = []
    expect(setClickSuppressionV2Mode('quiet-only', {
      setItem: (key, value) => { written.push([key, value]) },
    })).toBe(true)
    expect(written).toEqual([[CLICK_SUPPRESSION_V2_MODE_STORAGE_KEY, 'quiet-only']])
  })

  it('reports when the experiment choice cannot be stored', () => {
    expect(setClickSuppressionV2Mode('full', null)).toBe(false)
    expect(setClickSuppressionV2Mode('full', {
      setItem: () => { throw new Error('blocked') },
    })).toBe(false)
  })
})
