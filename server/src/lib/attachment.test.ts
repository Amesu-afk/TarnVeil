import { describe, expect, it } from 'vitest'
import { signUploadUrl } from './auth'
import { acceptUploadUrl, parseUploadUrl, sanitizeAttachment } from './attachment'
import { MAX_UPLOAD_BYTES } from '../routes/upload'

// Подпись загрузки — то, что не даёт «отмыть» доступ к чужому файлу: узнав URL из
// чужой лички, приложить его к своему сообщению или поставить аватаркой нельзя,
// потому что HMAC привязан к id загрузившего.

const OWNER = 'user-owner'
const STRANGER = 'user-stranger'
const FILE = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6.png'
const signed = (user = OWNER, file = FILE) => signUploadUrl(file, user)

const attachment = (over: Record<string, unknown> = {}) => ({
  url: signed(),
  name: 'cat.png',
  type: 'image/png',
  size: 1024,
  ...over,
})

describe('parseUploadUrl', () => {
  it('разбирает адрес с подписью на чистый путь и подпись', () => {
    const parsed = parseUploadUrl(signed())
    expect(parsed?.filename).toBe(FILE)
    expect(parsed?.clean).toBe(`/uploads/${FILE}`)
    expect(parsed?.proof).toBeTruthy()
  })

  it('принимает адрес без подписи, отдавая proof = null', () => {
    expect(parseUploadUrl(`/uploads/${FILE}`)).toMatchObject({ filename: FILE, proof: null })
  })

  it('отвергает всё, что не из нашей папки загрузок', () => {
    expect(parseUploadUrl(`https://evil.example/uploads/${FILE}`)).toBeNull()
    expect(parseUploadUrl(`//evil.example/uploads/${FILE}`)).toBeNull()
    expect(parseUploadUrl(`/other/${FILE}`)).toBeNull()
    expect(parseUploadUrl('')).toBeNull()
  })

  // Имя обязано совпадать с тем, что генерирует загрузка: 32 hex + короткое расширение.
  // Этим же отсекается выход из каталога.
  it('отвергает выход за пределы каталога и произвольные имена', () => {
    expect(parseUploadUrl('/uploads/../../etc/passwd')).toBeNull()
    expect(parseUploadUrl('/uploads/..%2f..%2fetc%2fpasswd')).toBeNull()
    expect(parseUploadUrl('/uploads/notahash.png')).toBeNull()
    expect(parseUploadUrl(`/uploads/${FILE}/../other.png`)).toBeNull()
    // Верхний регистр в hex тоже не наш формат.
    expect(parseUploadUrl('/uploads/A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6.png')).toBeNull()
  })
})

describe('sanitizeAttachment — можно приложить только свой файл', () => {
  it('принимает вложение со своей подписью', () => {
    const result = sanitizeAttachment(attachment(), OWNER)
    expect(result).toMatchObject({ url: `/uploads/${FILE}`, name: 'cat.png', type: 'image/png', size: 1024 })
  })

  // Главное свойство модуля: чужая подпись не работает.
  it('отвергает файл, загруженный другим пользователем', () => {
    expect(sanitizeAttachment(attachment(), STRANGER)).toBeNull()
  })

  it('отвергает адрес вовсе без подписи', () => {
    expect(sanitizeAttachment(attachment({ url: `/uploads/${FILE}` }), OWNER)).toBeNull()
  })

  it('отвергает подделанную подпись', () => {
    expect(sanitizeAttachment(attachment({ url: `/uploads/${FILE}?u=deadbeef` }), OWNER)).toBeNull()
  })

  // Подпись считается от пары (пользователь, имя файла) — её нельзя переставить
  // на другой файл того же загрузившего.
  it('не принимает подпись, выданную для другого файла', () => {
    const otherFile = 'ffffffffffffffffffffffffffffffff.png'
    const proof = new URLSearchParams(signed(OWNER, otherFile).split('?')[1]).get('u')
    expect(sanitizeAttachment(attachment({ url: `/uploads/${FILE}?u=${proof}` }), OWNER)).toBeNull()
  })

  it('в БД сохраняет чистый путь без подписи', () => {
    expect(sanitizeAttachment(attachment(), OWNER)?.url).toBe(`/uploads/${FILE}`)
  })

  it('отвергает недопустимый размер', () => {
    expect(sanitizeAttachment(attachment({ size: 0 }), OWNER)).toBeNull()
    expect(sanitizeAttachment(attachment({ size: -1 }), OWNER)).toBeNull()
    expect(sanitizeAttachment(attachment({ size: MAX_UPLOAD_BYTES + 1 }), OWNER)).toBeNull()
    expect(sanitizeAttachment(attachment({ size: Number.NaN }), OWNER)).toBeNull()
    expect(sanitizeAttachment(attachment({ size: '1024' }), OWNER)).toBeNull()
  })

  it('принимает ровно предельный размер', () => {
    expect(sanitizeAttachment(attachment({ size: MAX_UPLOAD_BYTES }), OWNER)).not.toBeNull()
  })

  // Своё число здесь однажды отстало от /upload: файл на 10–50 МБ заливался целиком и
  // молча отвергался уже на отправке. Стережём именно совпадение, а не конкретные МБ.
  it('держит тот же потолок, что и сама загрузка', () => {
    const justOver = sanitizeAttachment(attachment({ size: MAX_UPLOAD_BYTES + 1 }), OWNER)
    const atLimit = sanitizeAttachment(attachment({ size: MAX_UPLOAD_BYTES }), OWNER)
    expect(justOver).toBeNull()
    expect(atLimit?.size).toBe(MAX_UPLOAD_BYTES)
  })

  it('обрезает слишком длинные имя и тип, а не отвергает вложение', () => {
    const result = sanitizeAttachment(attachment({ name: 'я'.repeat(400), type: 'x'.repeat(200) }), OWNER)
    expect(result?.name).toHaveLength(255)
    expect(result?.type).toHaveLength(100)
  })

  it('подставляет запасные имя и тип, когда их нет', () => {
    const result = sanitizeAttachment(attachment({ name: undefined, type: undefined }), OWNER)
    expect(result).toMatchObject({ name: 'файл', type: 'application/octet-stream' })
  })

  it('не падает на мусоре вместо объекта', () => {
    for (const junk of [null, undefined, 'строка', 42, [], true]) {
      expect(sanitizeAttachment(junk, OWNER)).toBeNull()
    }
  })
})

describe('acceptUploadUrl — аватарки и баннеры', () => {
  it('принимает новый файл со своей подписью', () => {
    expect(acceptUploadUrl(signed(), OWNER, null)).toBe(`/uploads/${FILE}`)
  })

  // Форма настроек присылает поле, даже если его не трогали: уже сохранённое
  // значение проходит без подписи.
  it('пропускает уже сохранённое значение без подписи', () => {
    const current = `/uploads/${FILE}`
    expect(acceptUploadUrl(current, OWNER, current)).toBe(current)
  })

  it('не даёт поставить чужой файл, узнав его адрес', () => {
    expect(acceptUploadUrl(signed(), STRANGER, null)).toBeNull()
    expect(acceptUploadUrl(`/uploads/${FILE}`, STRANGER, null)).toBeNull()
  })

  it('не принимает чужой файл под видом текущего значения', () => {
    const foreign = 'ffffffffffffffffffffffffffffffff.png'
    expect(acceptUploadUrl(`/uploads/${foreign}`, STRANGER, `/uploads/${FILE}`)).toBeNull()
  })
})
