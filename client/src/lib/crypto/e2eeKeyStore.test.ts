import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Ключи E2EE в IndexedDB должны лежать ОТДЕЛЬНОЙ записью на каждого пользователя.
//
// Раньше запись была одна на весь браузер ('self', 'master', 'retired' и их
// зашифрованные варианты), с полем uid внутри. Вход вторым аккаунтом молча затирал
// ключ первого: при чтении uid не совпадал, и ключ считался отсутствующим.
//
// Для обычного аккаунта это лечится входом с паролем. Для ГОСТЯ — ничем: пароль у него
// случайный и никогда не показывается, кода восстановления у гостей нет. Двое гостей
// подряд в одном браузере означали, что переписка первого не читается больше никогда,
// с советом «войдите заново», выполнить который он не может.
//
// Проверяем по исходнику: поднять здесь настоящий IndexedDB нечем, а условие простое —
// запись адресуется идентификатором пользователя.

const source = readFileSync(fileURLToPath(new URL('./e2ee.ts', import.meta.url)), 'utf8')

/** Все ключи записей, которыми пользуются idbSet/idbGet. */
function recordKeys(): string[] {
  return [...source.matchAll(/idb(?:Set|Get|Delete)(?:<[^>]*>)?\(\s*(`[^`]*`|'[^']*')/g)]
    .map((m) => m[1].slice(1, -1))
}

describe('хранилище ключей E2EE', () => {
  const keys = recordKeys()

  it('находит записи, которыми пользуется модуль', () => {
    expect(keys.length).toBeGreaterThan(4)
  })

  it('каждая ЗАПИСЫВАЕМАЯ запись адресуется идентификатором пользователя', () => {
    // Читать общие записи по-прежнему можно — это перенос со старой схемы. А вот
    // писать в них нельзя: именно запись затирала чужой ключ.
    const written = [...source.matchAll(/idbSet\(\s*(`[^`]*`|'[^']*')/g)].map((m) => m[1].slice(1, -1))
    expect(written.length).toBeGreaterThan(3)
    for (const key of written) {
      expect(key, `запись «${key}» общая на весь браузер`).toContain('${uid}')
    }
  })

  it('pending настройки секретных чатов тоже адресуется идентификатором пользователя', () => {
    expect(source).toContain('`secret_setup_pending:${uid}`')
    expect(source).toContain('secretPendingKey(meId)')
  })

  it('старые общие записи всё ещё читаются — иначе ключ пропал бы при обновлении', () => {
    for (const legacy of ['master_encrypted', 'retired_encrypted']) {
      expect(source, `нет переноса со старой записи «${legacy}»`).toContain(`idbGet<{ uid: string; encrypted: string }>('${legacy}')`)
    }
    expect(source).toContain('LEGACY_SEALED')
    expect(source).toContain('LEGACY_PLAIN')
  })

  it('прочитанный старый ключ переносится на свою запись', () => {
    // Иначе он остался бы в общей записи и был бы затёрт следующим аккаунтом —
    // то есть починка работала бы только до первого переключения.
    for (const own of ['selfSealedKey(uid)', 'selfPlainKey(uid)', '`master:${uid}`', '`retired:${uid}`']) {
      expect(source, `нет переноса на «${own}»`).toContain(`idbSet(${own}`)
    }
  })
})
