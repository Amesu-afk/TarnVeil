// Общие правила для английского каталога: генератор ими выправляет свежий
// автоперевод, проверка — стережёт уже лежащий в репозитории файл. Держим в
// одном месте, чтобы генерация и гейт не разъезжались.

// Нулевой ширины и управляющие символы направления письма. Автопереводчик
// вставляет их незаметно, а в интерфейс они едут как есть.
const INVISIBLE_PATTERN = '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]'

const rejectedFragments = [
  'less soap',
  'account pinned',
  'acoustic winding',
  'key is returned and closed',
  'old key is up',
]

// Автоперевод роняет длинное тире в дефис, и фраза начинает выглядеть
// машинной там, где по-русски была нормальная пунктуация.
function restoreEmDash(source, translation) {
  if (!source.includes('—')) return translation
  return translation.replaceAll(' - ', ' — ').replaceAll(' – ', ' — ')
}

export function normalizeTranslation(source, translation) {
  const stripped = translation.replace(new RegExp(INVISIBLE_PATTERN, 'gu'), '')
  return restoreEmDash(source, stripped)
}

export function findIssues(source, translation) {
  const issues = []
  if (typeof translation !== 'string' || !translation.trim()) {
    issues.push(`Empty English translation: ${source}`)
    return issues
  }
  if (/\p{Script=Cyrillic}/u.test(translation)) {
    issues.push(`Cyrillic remains in English translation: ${source}`)
  }
  const found = translation.match(new RegExp(INVISIBLE_PATTERN, 'gu'))
  if (found) {
    const codes = [...new Set(found)].map(
      (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`
    )
    issues.push(`Invisible control characters (${codes.join(', ')}) in English translation: ${source}`)
  }
  if (source.includes('—') && / [-–] /.test(translation)) {
    issues.push(`Em dash was flattened to a hyphen in English translation: ${source}`)
  }
  const normalized = translation.toLocaleLowerCase('en-US')
  for (const fragment of rejectedFragments) {
    if (normalized.includes(fragment)) {
      issues.push(`Rejected machine-translation fragment "${fragment}": ${source}`)
    }
  }
  return issues
}
