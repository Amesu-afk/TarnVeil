import { isEmojiOnly, isGifOnly } from '../format'

// Разбор текста сообщения перед отправкой в переводчик.
//
// Переводить сообщение целиком нельзя: в тексте живут ссылки, упоминания вида
// <@userId> и код, а модель охотно превращает их в слова — упоминание после этого не
// кликается, ссылка ведёт в никуда, а код перестаёт быть кодом. Поэтому такие куски
// вырезаются и отдаются модели под видом плейсхолдеров ⟦0⟧, ⟦1⟧…
//
// Почему плейсхолдеры, а не разрезание по токенам (как было сначала): разрезанное
// сообщение теряет контекст, и качество падает заметно. Замер на живой модели,
// «hey <@u1> can you check the build i pushed» → русский:
//
//   кусками: «Привет» + <@u1> + «Можете ли вы проверить сборку, которую я толкнул»
//   целиком: «Эй, {0}, можешь проверить сборку, которую я продвинул?»
//
// Целая фраза даёт и верный регистр в середине, и нормальную пунктуацию. Опасение, что
// модель коверкает плейсхолдеры, замером не подтвердилось: ⟦n⟧ пережили перевод в
// начале, в середине, в конце и по двое. Но подстраховка осталась — не совпало число
// плейсхолдеров, значит откатываемся на разрезание по токенам (см. translateBody).

// Куски, которые переводить нельзя. Отдельно от CONTENT_TOKENS в lib/format.ts: тот
// список описывает ОТРИСОВКУ, а здесь нужен свой — с кодом, который отрисовщик разбирает
// другой регуляркой (format.ts), а переводчику скармливать нельзя вовсе.
const TOKEN_SOURCE =
  '```[\\s\\S]*?```|`[^`\\n]+`|https?:\\/\\/[^\\s]+|<@&?[a-zA-Z0-9_-]+>|<#[a-zA-Z0-9_-]+>'
const TOKENS = new RegExp(`(${TOKEN_SOURCE})`)
const TOKEN_SCANNER = new RegExp(TOKEN_SOURCE, 'g')
const PLACEHOLDER_SCANNER = /⟦(\d+)⟧/g

export interface TextSegment {
  text: string
  // false — служебный кусок (ссылка, упоминание, код): отдаём как есть
  translatable: boolean
}

export function splitForTranslation(text: string): TextSegment[] {
  const parts = text.split(TOKENS)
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

// --- перевод тела сообщения ---

interface Masked {
  // Текст, где каждый служебный кусок заменён на ⟦n⟧
  text: string
  tokens: string[]
}

function mask(text: string): Masked {
  const tokens: string[] = []
  const masked = text.replace(TOKEN_SCANNER, (token) => {
    tokens.push(token)
    return `⟦${tokens.length - 1}⟧`
  })
  return { text: masked, tokens }
}

function unmask(text: string, tokens: string[]): string {
  return text.replace(PLACEHOLDER_SCANNER, (whole, index: string) => tokens[Number(index)] ?? whole)
}

function placeholdersOf(text: string): string {
  return (text.match(PLACEHOLDER_SCANNER) ?? []).join(',')
}

// Перевести одну строку целиком, вместе с плейсхолдерами. null — модель потеряла или
// размножила плейсхолдер, доверять такому переводу нельзя.
async function translateWhole(line: string, translate: Translate): Promise<string | null> {
  const core = line.trim()
  const out = preserveEdges(line, await translate(core))
  return placeholdersOf(out) === placeholdersOf(core) ? out : null
}

// Запасной путь: переводим только человеческие куски между токенами, по одному.
// Хуже по качеству (кусок без контекста), зато служебное точно уцелеет.
async function translateBySegments(original: string, translate: Translate): Promise<string> {
  const segments = splitForTranslation(original)
  const translated = await Promise.all(
    segments
      .filter((s) => s.translatable)
      .map(async (s) => {
        const core = s.text.trim()
        // Кусок из одних пробелов между двумя токенами: переводить нечего,
        // а модель на пустой строке только зря разбудится.
        if (!core) return s.text
        return preserveEdges(s.text, await translate(core))
      })
  )
  return joinTranslated(segments, translated)
}

export type Translate = (text: string) => Promise<string>

// Перевести сообщение целиком.
//
// ПОСТРОЧНО — и это не мелочь. Модель склеивает строки в одну фразу: «first line\nsecond
// line\nthird line» возвращается как «Первая строка Вторая линия Третья линия». Список,
// объявление, инструкция — всё, что человек разбил на строки намеренно, схлопывалось в
// простыню. Заодно это единственная защита содержимого ```блоков```: их переносы модель
// съедала вместе с остальными.
export async function translateBody(text: string, translate: Translate): Promise<string> {
  const { text: masked, tokens } = mask(text)
  const lines = await Promise.all(
    masked.split('\n').map(async (line) => {
      // Строка без единой буквы вне плейсхолдеров (пустая, одна ссылка, один блок кода)
      // модели не нужна — вернём как есть.
      if (!hasLetters(line.replace(PLACEHOLDER_SCANNER, ' '))) return unmask(line, tokens)
      const whole = await translateWhole(line, translate)
      return whole !== null ? unmask(whole, tokens) : translateBySegments(unmask(line, tokens), translate)
    })
  )
  return lines.join('\n')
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
