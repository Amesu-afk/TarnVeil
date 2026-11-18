import { describe, expect, it } from 'vitest'
import { parseDmThread, readKindForThread } from './dmThread'

describe('потоки личной переписки', () => {
  it('старые клиенты без поля thread попадают в обычный чат', () => {
    expect(parseDmThread(undefined)).toBe('main')
    expect(parseDmThread('')).toBe('main')
    expect(parseDmThread('что-то')).toBe('main')
  })

  it('секретный поток распознаётся только точным значением', () => {
    expect(parseDmThread('secret')).toBe('secret')
    expect(parseDmThread('Secret')).toBe('main')
  })

  it('непрочитанное секретного и обычного потоков не смешивается', () => {
    expect(readKindForThread('main')).toBe('dm')
    expect(readKindForThread('secret')).toBe('dm_secret')
  })
})
