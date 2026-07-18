import { describe, expect, it } from 'vitest'
import { originAllowed } from './app'

describe('originAllowed', () => {
  it.each([
    undefined,
    'null',
    'https://tarnveil.ru',
    'https://www.tarnveil.ru',
    'http://localhost:5173',
    'https://localhost',
    'capacitor://localhost',
    'http://127.0.0.1:5173',
    'http://tauri.localhost',
    'https://tauri.localhost'
  ])('allows trusted application origin %s', (origin) => {
    expect(originAllowed(origin)).toBe(true)
  })

  it.each([
    'https://example.com',
    'https://evil.tauri.localhost',
    'https://tarnveil.ru.example.com',
    'not a URL'
  ])('rejects untrusted origin %s', (origin) => {
    expect(originAllowed(origin)).toBe(false)
  })
})
