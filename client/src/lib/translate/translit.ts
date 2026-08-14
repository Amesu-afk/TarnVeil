// Отличить перевод от транслитерации.
//
// Встроенная модель никогда не отвечает «не знаю»: незнакомое слово она просто
// переписывает буквами целевого алфавита. На названиях комнат это видно сразу
// (замер на живой модели, en→ru):
//
//   General → Общий · Music room → музыкальная комната · Study hall → Учебный зал
//   grfytf  → Грфитф · Lobby → Лобби · AFK → АФК · Dota → дота
//
// Первая строка — ради чего всё затевалось. Вторая — чистая потеря: смысла не
// прибавилось, а узнаваемость пропала. «Грфитф» не поймёт никто, включая того, кто эту
// комнату создал. Порогом уверенности это не лечится: определитель даёт бессмысленному
// «sfdsfsdf» 0.74, а настоящему «Lobby» — 0.34.
//
// Поэтому сравниваем не смысл, а буквы: если перевод, переписанный обратно латиницей,
// почти совпал с оригиналом — модель ничего не перевела, и показывать надо оригинал.

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
}

// Строка к виду, в котором её можно сравнивать буква с буквой: латиница, нижний
// регистр, без пробелов и знаков.
function romanize(text: string): string {
  return text
    .toLowerCase()
    .split('')
    .map((char) => CYRILLIC_TO_LATIN[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]/g, '')
}

function distance(a: string, b: string): number {
  if (!a.length || !b.length) return Math.max(a.length, b.length)
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    previous = current
  }
  return previous[b.length]
}

// Четверть длины — запас на швы транслитерации: «Грфитф» → grfitf против grfytf
// расходится одной буквой, «Лобби» → lobbi против lobby тоже. Настоящий перевод
// расходится с оригиналом целиком («Общий» → obschiy против general).
const SAME_WORD_RATIO = 0.25

export function looksTransliterated(original: string, translated: string): boolean {
  const from = romanize(original)
  const to = romanize(translated)
  if (!from || !to) return false
  return distance(from, to) <= Math.max(from.length, to.length) * SAME_WORD_RATIO
}
