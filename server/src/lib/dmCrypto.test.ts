import { describe, expect, it } from 'vitest'
import { decryptDM, dmEncryptionEnabled, encryptDM } from './dmCrypto'

// Шифрование лички «в покое»: защищает от утёкшего дампа БД, но не от компрометации
// сервера — ключ у сервера. Тесты идут с DM_ENC_KEY из vitest.config.ts.

const PREFIX = 'enc:v1:'

describe('шифрование личных сообщений в БД', () => {
  it('в тестовом окружении шифрование включено', () => {
    expect(dmEncryptionEnabled()).toBe(true)
  })

  it('расшифровывает обратно ровно исходный текст', () => {
    const text = 'привет, это личное сообщение'
    expect(decryptDM(encryptDM(text))).toBe(text)
  })

  it('не теряет юникод, эмодзи и переводы строк', () => {
    const text = 'Привет 👋\nСтрока с «кавычками» и \tтабом — ok'
    expect(decryptDM(encryptDM(text))).toBe(text)
  })

  it('переживает длинное сообщение', () => {
    const text = 'я'.repeat(20000)
    expect(decryptDM(encryptDM(text))).toBe(text)
  })

  it('кладёт шифротекст под версионированным префиксом', () => {
    const stored = encryptDM('текст')
    expect(stored.startsWith(PREFIX)).toBe(true)
    expect(stored).not.toContain('текст')
  })

  // Личка бывает «только вложение»: content = '' — шифровать нечего, и пустая строка
  // должна остаться пустой, иначе в списке диалогов появится мусор.
  it('не трогает пустую строку', () => {
    expect(encryptDM('')).toBe('')
    expect(decryptDM('')).toBe('')
  })

  it('никогда не повторяет шифротекст для одного и того же сообщения', () => {
    const text = 'одинаковый текст'
    expect(encryptDM(text)).not.toBe(encryptDM(text))
  })
})

describe('чтение того, что зашифровать не удалось', () => {
  // Обратная совместимость: сообщения, записанные до включения шифрования.
  it('старый открытый текст читается как есть', () => {
    expect(decryptDM('сообщение из времён до шифрования')).toBe('сообщение из времён до шифрования')
    expect(decryptDM('текст со словом enc:v1: в середине')).toBe('текст со словом enc:v1: в середине')
  })

  // Одно битое сообщение не должно ронять загрузку всей переписки — отсюда
  // плейсхолдер вместо исключения.
  it('подменённый шифротекст даёт плейсхолдер, а не исключение', () => {
    const stored = encryptDM('секрет')
    const raw = Buffer.from(stored.slice(PREFIX.length), 'base64')
    raw[raw.length - 1] ^= 0xff // портим последний байт шифротекста
    const tampered = PREFIX + raw.toString('base64')

    expect(() => decryptDM(tampered)).not.toThrow()
    expect(decryptDM(tampered)).toBe('🔒 [не удалось расшифровать]')
  })

  it('испорченный тег целостности тоже не расшифровывается', () => {
    const stored = encryptDM('секрет')
    const raw = Buffer.from(stored.slice(PREFIX.length), 'base64')
    raw[12] ^= 0xff // первый байт GCM-тега
    expect(decryptDM(PREFIX + raw.toString('base64'))).toBe('🔒 [не удалось расшифровать]')
  })

  it.each(['', 'не-base64!!!', 'AAAA'])('обрезанные данные после префикса не роняют чтение: %s', (junk) => {
    expect(() => decryptDM(PREFIX + junk)).not.toThrow()
    expect(decryptDM(PREFIX + junk)).toBe('🔒 [не удалось расшифровать]')
  })
})
