import { describe, expect, it } from 'vitest'
import { loginFormError, recoverFormError, registerFormError } from './loginForm'

// Форма проверяет то же, что сервер (server/src/lib/auth.ts): иначе каждая опечатка
// тратит лимит регистраций по IP и человек упирается в «слишком много попыток».
describe('проверка формы регистрации на месте', () => {
  it('пропускает нормальные логин и пароль', () => {
    expect(registerFormError('alex', 'секрет123')).toBeNull()
    expect(registerFormError('Аня_Петрова', '123456')).toBeNull()
    expect(registerFormError('  alex  ', '123456')).toBeNull() // пробелы по краям сервер срежет сам
  })

  it('ловит пустые поля', () => {
    expect(registerFormError('', 'секрет123')).toMatch(/Укажи имя и пароль/)
    expect(registerFormError('alex', '')).toMatch(/Укажи имя и пароль/)
  })

  it('ловит длину имени — те же границы, что на сервере', () => {
    expect(registerFormError('ab', '123456')).toMatch(/минимум 3/)
    expect(registerFormError('a'.repeat(21), '123456')).toMatch(/максимум 20/)
    expect(registerFormError('a'.repeat(20), '123456')).toBeNull()
  })

  it('ловит недопустимые символы в имени', () => {
    expect(registerFormError('alex petrov', '123456')).toMatch(/только буквы/)
    expect(registerFormError('alex@mail', '123456')).toMatch(/только буквы/)
    expect(registerFormError('alex.pet-rov_1', '123456')).toBeNull()
  })

  it('ловит короткий пароль и упирается в предел bcrypt по БАЙТАМ', () => {
    expect(registerFormError('alex', '12345')).toMatch(/минимум 6/)
    expect(registerFormError('alex', '123456')).toBeNull()
    // Кириллица — 2 байта на символ: 37 букв это 74 байта, дальше bcrypt молча обрежет.
    expect(registerFormError('alex', 'п'.repeat(37))).toMatch(/слишком длинный/)
    expect(registerFormError('alex', 'п'.repeat(36))).toBeNull()
  })
})

// Пустой вход раньше уходил на сервер и возвращался безликим «Укажи имя и пароль» —
// новичок с рекламы так и не узнавал, что ему нужна регистрация, а не вход.
describe('проверка формы входа на месте', () => {
  it('пропускает заполненную форму и НЕ судит пароль по правилам регистрации', () => {
    expect(loginFormError('alex', 'секрет123')).toBeNull()
    // Короткий пароль и странное имя решает сервер: старые аккаунты заводились по другим правилам.
    expect(loginFormError('al', '123')).toBeNull()
  })

  it('называет, какое именно поле пустое', () => {
    expect(loginFormError('', '')).toBe('Укажите имя пользователя и пароль')
    expect(loginFormError('   ', '')).toBe('Укажите имя пользователя и пароль')
    expect(loginFormError('', 'секрет123')).toBe('Укажите имя пользователя')
    expect(loginFormError('alex', '')).toBe('Укажите пароль')
  })
})

// Форма возврата доступа — единственная дверь для забывшего пароль. Ошибиться в ней
// дороже, чем в регистрации: лимит попыток жёсткий (5 за 15 минут), и каждая опечатка,
// доехавшая до сервера, тратит одну из них.
describe('проверка формы возврата доступа', () => {
  const code = 'abcde-fghij-kmnpq-rstuv-wxyz2'

  it('пропускает заполненную форму', () => {
    expect(recoverFormError('alex', code, 'секрет123', 'секрет123')).toBeNull()
  })

  it('требует логин', () => {
    expect(recoverFormError('', code, 'секрет123', 'секрет123')).toMatch(/логин/i)
    expect(recoverFormError('   ', code, 'секрет123', 'секрет123')).toMatch(/логин/i)
  })

  it('ловит неполный код до отправки', () => {
    expect(recoverFormError('alex', '', 'секрет123', 'секрет123')).toMatch(/не полностью/)
    expect(recoverFormError('alex', 'abcde-fghij', 'секрет123', 'секрет123')).toMatch(/не полностью/)
  })

  it('прощает регистр, пробелы и потерянные дефисы — код переписывают с бумаги', () => {
    expect(recoverFormError('alex', 'ABCDE FGHIJ KMNPQ RSTUV WXYZ2', 'секрет123', 'секрет123')).toBeNull()
    expect(recoverFormError('alex', 'abcdefghijkmnpqrstuvwxyz2', 'секрет123', 'секрет123')).toBeNull()
  })

  it('держит те же границы пароля, что и регистрация', () => {
    expect(recoverFormError('alex', code, '12345', '12345')).toMatch(/минимум 6/)
    expect(recoverFormError('alex', code, 'п'.repeat(37), 'п'.repeat(37))).toMatch(/слишком длинный/)
    expect(recoverFormError('alex', code, 'п'.repeat(36), 'п'.repeat(36))).toBeNull()
  })

  it('ловит расхождение паролей', () => {
    expect(recoverFormError('alex', code, 'секрет123', 'секрет124')).toMatch(/не совпадают/)
  })
})
