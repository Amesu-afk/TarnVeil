import { describe, expect, it } from 'vitest'
import {
  isTranslatable,
  joinTranslated,
  preserveEdges,
  splitForTranslation,
  textForDetection,
} from './segments'

describe('splitForTranslation', () => {
  it('оставляет упоминание отдельным непереводимым куском', () => {
    const segments = splitForTranslation('привет, <@abc123>, как дела')
    expect(segments).toEqual([
      { text: 'привет, ', translatable: true },
      { text: '<@abc123>', translatable: false },
      { text: ', как дела', translatable: true },
    ])
  })

  it('не отдаёт переводчику ссылки', () => {
    const segments = splitForTranslation('смотри https://example.com/a?b=1 тут')
    expect(segments.filter((s) => !s.translatable).map((s) => s.text)).toEqual(['https://example.com/a?b=1'])
  })

  it('различает канал и роль', () => {
    const segments = splitForTranslation('в <#chan1> и <@&role1> сказали')
    expect(segments.filter((s) => !s.translatable).map((s) => s.text)).toEqual(['<#chan1>', '<@&role1>'])
  })

  it('сообщение без токенов — один переводимый кусок', () => {
    expect(splitForTranslation('обычный текст')).toEqual([{ text: 'обычный текст', translatable: true }])
  })
})

describe('joinTranslated', () => {
  it('подставляет переводы только в переводимые куски и сохраняет порядок', () => {
    const segments = splitForTranslation('привет, <@abc123>, как дела')
    expect(joinTranslated(segments, ['hello, ', ', how are you'])).toBe('hello, <@abc123>, how are you')
  })

  it('при нехватке переводов оставляет оригинал куска', () => {
    const segments = splitForTranslation('раз <@u1> два')
    expect(joinTranslated(segments, ['one '])).toBe('one <@u1> два')
  })
})

describe('preserveEdges', () => {
  it('возвращает обрезанные моделью пробелы по краям', () => {
    // Реальная модель на «глянь » отвечает «Look» — без хвостового пробела.
    expect(preserveEdges('глянь ', 'Look')).toBe('Look ')
    expect(preserveEdges(' вот тут ', 'right here')).toBe(' right here ')
  })

  it('не добавляет пробелов там, где их не было', () => {
    expect(preserveEdges('круто', 'Cool')).toBe('Cool')
  })

  it('срезает пробелы, которые модель добавила от себя', () => {
    expect(preserveEdges('круто', '  Cool  ')).toBe('Cool')
  })

  it('возвращает ведущий знак, съеденный моделью', () => {
    // «привет, <@bob>, как дела» давало «hello, <@bob>how are you»: модель
    // нормализовала «, как дела» в «how are you» и потеряла запятую с пробелом.
    expect(preserveEdges(', как дела', 'how are you')).toBe(', how are you')
  })

  it('не удваивает знак, если модель его сохранила', () => {
    expect(preserveEdges(', как дела', ', how are you')).toBe(', how are you')
  })

  it('не трогает кусок, начинающийся с буквы', () => {
    expect(preserveEdges('как дела', 'how are you')).toBe('how are you')
  })
})

describe('isTranslatable', () => {
  it('обычный текст переводим', () => {
    expect(isTranslatable('привет, как дела')).toBe(true)
  })

  it('пустое и пробельное — нет', () => {
    expect(isTranslatable('')).toBe(false)
    expect(isTranslatable('   ')).toBe(false)
  })

  it('сообщение из одних эмодзи не будит модель', () => {
    expect(isTranslatable('👋')).toBe(false)
    expect(isTranslatable('😄😄😄')).toBe(false)
  })

  it('текст без букв переводить нечего', () => {
    expect(isTranslatable(')))')).toBe(false)
    expect(isTranslatable('+1')).toBe(false)
    expect(isTranslatable('2026-08-12')).toBe(false)
  })

  it('голая ссылка непереводима — букв за пределами токена нет', () => {
    expect(isTranslatable('https://example.com/page')).toBe(false)
  })

  it('ссылка с текстом вокруг — переводима', () => {
    expect(isTranslatable('глянь https://example.com')).toBe(true)
  })

  it('одно упоминание без слов не переводим', () => {
    expect(isTranslatable('<@abc123>')).toBe(false)
  })
})

describe('textForDetection', () => {
  it('выбрасывает ссылки и упоминания', () => {
    // Латиница ссылки на коротком русском сообщении легко перевешивает пару слов —
    // определитель языка не должен её видеть.
    expect(textForDetection('глянь <@u1> https://example.com/very-long-english-path')).toBe('глянь')
  })

  it('схлопывает пробелы, оставшиеся от вырезанных кусков', () => {
    expect(textForDetection('раз  <@u1>   два')).toBe('раз два')
  })

  it('пустая строка, когда переводить нечего', () => {
    expect(textForDetection('<@u1>')).toBe('')
  })
})
