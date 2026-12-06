import { describe, expect, it } from 'vitest'
import { safeToSend, type DmEncryptResult } from './e2ee'

// Можно ли выпускать наружу результат шифрования лички.
//
// Раньше «не удалось зашифровать» означало одно и то же для двух разных случаев, и
// сообщение в обоих уходило открытым текстом молча. Разница принципиальна: отсутствие
// ключа У СОБЕСЕДНИКА — законное состояние (не заходил после релиза E2EE), и блокировать
// отправку значило бы вообще лишить возможности ему написать. А отсутствие СВОЕГО ключа —
// сломанное устройство: человек уверен, что переписка зашифрована, а она ложится на
// сервер читаемой. Именно так выглядел баг с затиранием ключа вторым аккаунтом.

describe('можно ли отправлять результат шифрования', () => {
  it('зашифрованное — конечно', () => {
    expect(safeToSend({ ok: true, encrypted: true, content: 'e2e:...' })).toBe(true)
  })

  it('у собеседника нет ключа — отправляем, иначе с ним не написаться', () => {
    expect(safeToSend({ ok: true, encrypted: false, content: 'привет', reason: 'peer-not-ready' })).toBe(true)
  })

  it('ключ собеседника уже видели, но сейчас его нет — НЕ отправляем (downgrade)', () => {
    expect(safeToSend({ ok: true, encrypted: false, content: 'привет', reason: 'peer-key-unavailable' })).toBe(false)
  })

  it('СВОЕГО ключа нет — НЕ отправляем', () => {
    expect(safeToSend({ ok: true, encrypted: false, content: 'привет', reason: 'no-local-key' })).toBe(false)
  })

  it('пустой текст пропускаем: шифровать нечего, а вложение едет отдельно', () => {
    expect(safeToSend({ ok: true, encrypted: false, content: '', reason: 'empty' })).toBe(true)
  })

  it('сбой самого шифрования решает вызывающий — он спрашивает пользователя', () => {
    // ok:false обрабатывается отдельной веткой с подтверждением, здесь не блокируем.
    expect(safeToSend({ ok: false })).toBe(true)
  })

  it('результат без причины не блокируется — старая форма ответа', () => {
    const legacy = { ok: true, encrypted: false, content: 'привет' } as DmEncryptResult
    expect(safeToSend(legacy)).toBe(true)
  })
})
