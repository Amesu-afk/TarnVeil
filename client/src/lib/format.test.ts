import { describe, expect, it } from 'vitest'
import {
  convoTime,
  displayOf,
  formatDuration,
  formatLastSeen,
  formatSize,
  greetingWord,
  isGifOnly,
  isStickerOnly,
  markSticker,
  plural,
} from './format'

// Даты строим локальными конструкторами, а не ISO-строками с Z: сравнения внутри
// formatLastSeen идут через toDateString() в местном времени, и жёсткий UTC разошёлся бы
// между машиной разработчика (MSK) и прогоном в CI.
const at = (y: number, m: number, d: number, h = 12, min = 0, sec = 0) => new Date(y, m - 1, d, h, min, sec)
const iso = (date: Date) => date.toISOString()

describe('plural — русское склонение', () => {
  const форма = (n: number) => plural(n, 'участник', 'участника', 'участников')

  it.each([1, 21, 101, 1001])('%i → единственное число', (n) => {
    expect(форма(n)).toBe('участник')
  })

  it.each([2, 3, 4, 22, 34, 102])('%i → форма для 2–4', (n) => {
    expect(форма(n)).toBe('участника')
  })

  it.each([0, 5, 9, 25, 100])('%i → форма множественного числа', (n) => {
    expect(форма(n)).toBe('участников')
  })

  // Главная ловушка русского счёта: 11–14 идут по «многим», хотя оканчиваются на 1–4.
  it.each([11, 12, 13, 14, 111, 112])('%i → исключение для 11–14', (n) => {
    expect(форма(n)).toBe('участников')
  })
})

describe('formatSize', () => {
  it.each([
    [0, '0 Б'],
    [1023, '1023 Б'],
    [1024, '1 КБ'],
    [1536, '2 КБ'],
    [1024 * 1024, '1.0 МБ'],
    [1024 * 1024 * 1024, '1.0 ГБ'],
  ])('%i байт → %s', (bytes, expected) => {
    expect(formatSize(bytes)).toBe(expected)
  })
})

describe('displayOf', () => {
  it('предпочитает ник логину', () => {
    expect(displayOf({ username: 'amesu1', displayName: 'Амесу' })).toBe('Амесу')
  })

  it('падает обратно на логин, если ник пустой или не задан', () => {
    expect(displayOf({ username: 'amesu1', displayName: null })).toBe('amesu1')
    expect(displayOf({ username: 'amesu1', displayName: '' })).toBe('amesu1')
    expect(displayOf({ username: 'amesu1' })).toBe('amesu1')
  })
})

describe('formatLastSeen', () => {
  const now = at(2026, 7, 21, 23, 0)

  it('без отметки времени считает пользователя офлайн', () => {
    expect(formatLastSeen(null, now.getTime())).toBe('не в сети')
    expect(formatLastSeen(undefined, now.getTime())).toBe('не в сети')
  })

  it('не разваливается на битой дате', () => {
    expect(formatLastSeen('не-дата', now.getTime())).toBe('не в сети')
  })

  it.each([
    [at(2026, 7, 21, 22, 59, 1), 'был(а) только что'],
    [at(2026, 7, 21, 22, 30), 'был(а) 30 мин назад'],
    [at(2026, 7, 21, 20, 0), 'был(а) 3 ч назад'],
    [at(2026, 7, 20, 22, 0), 'был(а) вчера'],
  ])('%s → %s', (seen, expected) => {
    expect(formatLastSeen(iso(seen), now.getTime())).toBe(expected)
  })

  // Граница «только что» проходит строго по sec < 60: ровно минута — это уже «1 мин назад».
  it('переключается на минуты ровно на 60-й секунде', () => {
    expect(formatLastSeen(iso(at(2026, 7, 21, 22, 59, 1)), now.getTime())).toBe('был(а) только что')
    expect(formatLastSeen(iso(at(2026, 7, 21, 22, 59, 0)), now.getTime())).toBe('был(а) 1 мин назад')
  })

  // Время в будущем (расхождение часов клиента и сервера) не должно давать
  // отрицательных величин вроде «был(а) -5 мин назад».
  it('не показывает отрицательное время при часах, убежавших вперёд', () => {
    expect(formatLastSeen(iso(at(2026, 7, 22, 1, 0)), now.getTime())).toBe('был(а) только что')
  })
})

describe('isGifOnly / isStickerOnly', () => {
  it('признаёт .gif с произвольного хоста', () => {
    expect(isGifOnly('https://example.com/cat.gif')).toBe(true)
  })

  it('признаёт .webp только с известных GIF-CDN', () => {
    expect(isGifOnly('https://media.klipy.com/x.webp')).toBe(true)
    expect(isGifOnly('https://media.tenor.com/x.webp')).toBe(true)
    expect(isGifOnly('https://example.com/x.webp')).toBe(false)
  })

  it('не считает гифкой ссылку внутри текста и не-HTTP протоколы', () => {
    expect(isGifOnly('смотри https://example.com/cat.gif')).toBe(false)
    expect(isGifOnly('data:image/gif;base64,R0lGOD')).toBe(false)
    expect(isGifOnly('просто текст')).toBe(false)
  })

  it('отличает стикер от гифки по метке #sticker', () => {
    const url = 'https://example.com/cat.gif'
    expect(isStickerOnly(url)).toBe(false)
    expect(isStickerOnly(markSticker(url))).toBe(true)
    expect(isGifOnly(markSticker(url))).toBe(true)
  })

  it('markSticker не трогает ссылку, где фрагмент уже есть', () => {
    expect(markSticker('https://example.com/cat.gif#x')).toBe('https://example.com/cat.gif#x')
  })
})

describe('convoTime — время в списке диалогов', () => {
  const now = at(2026, 7, 21, 15, 0)

  it('сегодняшнее сообщение показывает часами', () => {
    expect(convoTime(iso(at(2026, 7, 21, 9, 30)), now)).toMatch(/^\d{2}:\d{2}$/)
  })

  it('вчерашнее подписывает словом', () => {
    expect(convoTime(iso(at(2026, 7, 20, 23, 59)), now)).toBe('Вчера')
  })

  it('более старое показывает датой', () => {
    const label = convoTime(iso(at(2026, 7, 5, 12, 0)), now)
    expect(label).not.toBe('Вчера')
    expect(label).toMatch(/5/)
  })

  // Граница суток: 00:01 сегодня — это «сегодня», а не «вчера».
  it('различает начало суток и конец предыдущих', () => {
    expect(convoTime(iso(at(2026, 7, 21, 0, 1)), now)).toMatch(/^\d{2}:\d{2}$/)
    expect(convoTime(iso(at(2026, 7, 20, 0, 1)), now)).toBe('Вчера')
  })
})

describe('greetingWord', () => {
  it.each([
    [0, 'Доброй ночи'],
    [4, 'Доброй ночи'],
    [5, 'Доброе утро'],
    [11, 'Доброе утро'],
    [12, 'Добрый день'],
    [17, 'Добрый день'],
    [18, 'Добрый вечер'],
    [23, 'Добрый вечер'],
  ])('в %i часов — «%s»', (hour, expected) => {
    expect(greetingWord(at(2026, 7, 21, hour, 0))).toBe(expected)
  })
})

describe('formatDuration — длительность звонка', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [59, '0:59'],
    [60, '1:00'],
    [61, '1:01'],
    [599, '9:59'],
    // До часа часы не показываем: короткий звонок не должен выглядеть как «0:59:00».
    [3599, '59:59'],
    // С часа и дальше минуты обязаны сбрасываться, а не расти до 60+.
    [3600, '1:00:00'],
    [3725, '1:02:05'],
    [7325, '2:02:05'],
    [36000, '10:00:00'],
  ])('%i секунд → %s', (sec, expected) => {
    expect(formatDuration(sec)).toBe(expected)
  })
})
