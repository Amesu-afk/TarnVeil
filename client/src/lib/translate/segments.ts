import { CONTENT_TOKENS, isEmojiOnly, isGifOnly } from '../format'

// Разбор текста сообщения перед отправкой в переводчик.
//
// Переводить сообщение целиком нельзя: в тексте живут ссылки и упоминания вида
// <@userId>, а модель охотно превращает их в слова — упоминание после этого не
// кликается, а ссылка ведёт в никуда. Поэтому текст режется по тем же границам, что
// и при отрисовке (CONTENT_TOKENS в lib/format.ts), и модели достаются только
// человеческие куски между токенами.
//
// Плата за это — контекст: «привет, <@id>, как дела» уедет двумя кусками. Для
// переписки терпимо (упоминания почти всегда с краю), а альтернатива с
// подстановкой плейсхолдеров хуже: их модель тоже коверкает, только молча.

export interface TextSegment {
  text: string
  // false — служебный кусок (ссылка, упоминание): отдаём как есть
  translatable: boolean
}

export function splitForTranslation(text: string): TextSegment[] {
  const parts = text.split(CONTENT_TOKENS)
  const segments: TextSegment[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === '') continue
    // split с группой захвата чередует: текст, токен, текст, токен… — нечётные индексы
    // это ровно то, что поймала группа.
    segments.push({ text: part, translatable: i % 2 === 0 })
  }
  return segments
}

// Собрать сообщение обратно. На вход — переводы ТОЛЬКО переводимых кусков, по порядку.
export function joinTranslated(segments: TextSegment[], translated: string[]): string {
  let next = 0
  return segments.map((s) => (s.translatable ? translated[next++] ?? s.text : s.text)).join('')
}

// Вернуть куску края, которые срезала модель.
//
// Две беды, обе видны только потому, что мы режем сообщение по ссылкам и упоминаниям —
// на сплошном тексте их не заметить. Обе пойманы живым прогоном на реальной модели:
// подставной переводчик в тестах текст не трогал и молчал.
//
//  1. Модель обрезает пробелы по краям: «глянь » → «Look», и «глянь <@u1> вот тут»
//     склеивалось в «Look<@u1>right here».
//  2. Модель нормализует пунктуацию и может съесть ведущий знак: «, как дела» →
//     «how are you». В сплошной фразе неважно, а у нас кусок приклеен прямо к
//     упоминанию: «привет, <@bob>, как дела» давало «hello, <@bob>how are you».
export function preserveEdges(original: string, translated: string): string {
  const lead = /^\s*/.exec(original)?.[0] ?? ''
  const trail = /\s*$/.exec(original)?.[0] ?? ''
  const core = original.trim()
  let out = translated.trim()

  // Возвращаем ведущий знак, только если модель его действительно потеряла: когда
  // перевод и так начинается не с буквы, второй запятой быть не должно.
  const leadPunctuation = /^[^\p{L}\p{N}]+/u.exec(core)?.[0] ?? ''
  if (leadPunctuation && /^[\p{L}\p{N}]/u.test(out)) out = leadPunctuation + out

  return lead + out + trail
}

// Есть ли в куске хоть одна буква любого алфавита. «)))», «+1», «2026-08-12», голые
// эмодзи — переводить нечего, и незачем будить модель.
function hasLetters(text: string): boolean {
  return /\p{L}/u.test(text)
}

// Стоит ли вообще звать переводчик. Дешёвые отказы до обращения к модели: гифка и
// стикер приходят голым URL, сообщение из одних эмодзи переводить бессмысленно.
export function isTranslatable(text: string): boolean {
  if (!text.trim()) return false
  if (isGifOnly(text) || isEmojiOnly(text)) return false
  return splitForTranslation(text).some((s) => s.translatable && hasLetters(s.text))
}

// Текст, по которому определяем язык: служебные куски только сбивают определитель
// (латиница ссылки на русском сообщении легко перевешивает пару слов).
export function textForDetection(text: string): string {
  return splitForTranslation(text)
    .filter((s) => s.translatable)
    .map((s) => s.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
