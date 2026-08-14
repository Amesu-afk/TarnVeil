import { describe, expect, it } from 'vitest'
import { looksTransliterated } from './translit'

// Пары взяты прогоном по живой модели в Chrome (en→ru), а не придуманы: именно так она
// поступает с названиями голосовых комнат.
describe('looksTransliterated', () => {
  it('узнаёт транслитерацию бессмысленного имени', () => {
    expect(looksTransliterated('grfytf', 'Грфитф')).toBe(true)
  })

  it('узнаёт транслитерацию знакомого слова', () => {
    expect(looksTransliterated('Lobby', 'Лобби')).toBe(true)
    expect(looksTransliterated('AFK', 'АФК')).toBe(true)
    expect(looksTransliterated('Dota', 'дота')).toBe(true)
  })

  it('считает транслитерацией и просто смену регистра', () => {
    // «sfdsfsdf» модель возвращает как «SFDSFSDF» — показывать это вместо оригинала
    // незачем.
    expect(looksTransliterated('sfdsfsdf', 'SFDSFSDF')).toBe(true)
    expect(looksTransliterated('CS2', 'CS2')).toBe(true)
  })

  it('настоящий перевод транслитерацией не считает', () => {
    expect(looksTransliterated('General', 'Общий')).toBe(false)
    expect(looksTransliterated('Game night', 'Ночь игры')).toBe(false)
    expect(looksTransliterated('Music room', 'музыкальная комната')).toBe(false)
    expect(looksTransliterated('Study hall', 'Учебный зал')).toBe(false)
    expect(looksTransliterated('main', 'главный')).toBe(false)
  })

  it('неверный по смыслу перевод — всё равно перевод', () => {
    // «chill» → «холод» модель переводит неправильно, но это её беда, а не наша:
    // буквы разошлись, значит она пыталась переводить.
    expect(looksTransliterated('chill', 'холод')).toBe(false)
  })

  it('работает и в обратную сторону', () => {
    expect(looksTransliterated('Лобби', 'Lobby')).toBe(true)
    expect(looksTransliterated('Общий голос', 'Common voice')).toBe(false)
  })

  it('строка без букв и цифр сравнению не поддаётся', () => {
    expect(looksTransliterated('...', '...')).toBe(false)
  })
})
