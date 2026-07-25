import { describe, expect, it } from 'vitest'
import { registerFormError } from './Login'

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
