import { describe, expect, it } from 'vitest'
import { E2EE_V1_PREFIX, E2EE_V2_PREFIX, isValidE2EEBlob } from './e2ee'

const v1 = (bytes: number) => E2EE_V1_PREFIX + Buffer.alloc(bytes).toString('base64')
const v2 = (bytes: number) => E2EE_V2_PREFIX + Buffer.alloc(bytes).toString('base64')

describe('валидация E2EE v1', () => {
  it('принимает base64 с минимальным размером IV + tag и длиннее', () => {
    expect(isValidE2EEBlob(v1(28))).toBe(true)
    expect(isValidE2EEBlob(v1(29))).toBe(true)
    expect(isValidE2EEBlob(v1(128))).toBe(true)
  })

  it('отвергает корректный base64 короче IV + GCM tag', () => {
    expect(isValidE2EEBlob(v1(27))).toBe(false)
    expect(isValidE2EEBlob('e2e:v1:AAA')).toBe(false)
    expect(isValidE2EEBlob('e2e:v1:AAAA')).toBe(false)
  })

  it('не принимает обычный текст и старый префикс за E2EE', () => {
    expect(isValidE2EEBlob('e2e:обычный текст')).toBe(false)
    expect(isValidE2EEBlob('текст про e2e:v1: внутри')).toBe(false)
    expect(isValidE2EEBlob('')).toBe(false)
    expect(isValidE2EEBlob(undefined)).toBe(false)
  })

  it('отвергает мусор, base64url, пробелы и неправильный padding', () => {
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + '!'.repeat(40))).toBe(false)
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + '_'.repeat(40))).toBe(false)
    expect(isValidE2EEBlob(v1(28) + '\n')).toBe(false)
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + 'A'.repeat(39) + '===')).toBe(false)
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + 'A'.repeat(41))).toBe(false)
  })

  it('требует каноничные младшие биты последнего base64-кванта', () => {
    const encoded = Buffer.alloc(28).toString('base64')
    const nonCanonical = `${encoded.slice(0, -3)}B${encoded.slice(-2)}`
    expect(Buffer.from(nonCanonical, 'base64')).toEqual(Buffer.alloc(28))
    expect(nonCanonical).not.toBe(encoded)
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + nonCanonical)).toBe(false)
  })

  it('не декодирует blob больше лимита сообщения', () => {
    expect(isValidE2EEBlob(E2EE_V1_PREFIX + 'A'.repeat(8000))).toBe(false)
  })
})

describe('валидация E2EE v2 (ив + фингерпринт ключа + tag)', () => {
  it('принимает минимальный IV+fp+tag и длиннее', () => {
    // v2 требует на 4 байта больше (keyFingerprint), чем v1.
    expect(isValidE2EEBlob(v2(32))).toBe(true)
    expect(isValidE2EEBlob(v2(128))).toBe(true)
  })

  it('отвергает v2 короче IV + fp + GCM tag', () => {
    expect(isValidE2EEBlob(v2(31))).toBe(false)
    expect(isValidE2EEBlob('e2e:v2:AAAA')).toBe(false)
  })

  it('не принимает неизвестную версию e2e:', () => {
    expect(isValidE2EEBlob('e2e:v3:' + Buffer.alloc(32).toString('base64'))).toBe(false)
  })

  it('отвергает неканоничный base64 в v2 так же строго, как в v1', () => {
    expect(isValidE2EEBlob(E2EE_V2_PREFIX + 'A'.repeat(39) + '===')).toBe(false)
    expect(isValidE2EEBlob(E2EE_V2_PREFIX + '!'.repeat(44))).toBe(false)
  })
})
