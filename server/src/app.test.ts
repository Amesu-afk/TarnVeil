import { afterEach, describe, expect, it, vi } from 'vitest'
import { originAllowed } from './app'

afterEach(() => {
  vi.unstubAllEnvs()
})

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

  it('does not open arbitrary localhost origins in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('CORS_ALLOWED_ORIGINS', '')
    expect(originAllowed('http://localhost:5173')).toBe(false)
    expect(originAllowed('http://127.0.0.1:3001')).toBe(false)
    // Нативные обёртки и Electron file:// должны продолжать работать.
    expect(originAllowed('https://localhost')).toBe(true)
    expect(originAllowed('capacitor://localhost')).toBe(true)
    expect(originAllowed('http://tauri.localhost')).toBe(true)
    expect(originAllowed('null')).toBe(true)
  })

  it('accepts origins configured through env in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://chat.example.test,https://admin.example.test')
    expect(originAllowed('https://chat.example.test')).toBe(true)
    expect(originAllowed('https://tarnveil.ru')).toBe(false)
  })

  it('can explicitly allow localhost in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('CORS_ALLOW_LOCALHOST', 'true')
    expect(originAllowed('http://localhost:5173')).toBe(true)
  })

  it('can disable null origin for a web-only deployment', () => {
    vi.stubEnv('CORS_ALLOW_NULL_ORIGIN', 'false')
    expect(originAllowed('null')).toBe(false)
  })
})
