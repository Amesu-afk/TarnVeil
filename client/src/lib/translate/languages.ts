import type { AppLanguage } from '../../i18n/LanguageProvider'

// Языки, на которые можно переводить входящие сообщения.
//
// Список короткий намеренно: каждая пара — это отдельная модель, которую пользователь
// докачивает на устройство. Показывать полсотни языков, из которых реально нужны два,
// значит продавать долгую загрузку под видом выбора.
//
// Названия храним готовыми строками, а не собираем правилом. Русский родительный падеж
// для подписи «Перевод с ___» из именительного не вывести («Английский» → «английского»,
// «Китайский» → «китайского», но «Русский» → «русского» — совпадение, а не правило).
// Intl.DisplayNames умеет только именительный.
export interface TranslationLanguage {
  code: string
  name: string
  nameEn: string
  // Родительный падеж для «Перевод с ___»
  from: string
}

export const TRANSLATION_LANGUAGES: TranslationLanguage[] = [
  { code: 'ru', name: 'Русский', nameEn: 'Russian', from: 'русского' },
  { code: 'en', name: 'Английский', nameEn: 'English', from: 'английского' },
  { code: 'uk', name: 'Украинский', nameEn: 'Ukrainian', from: 'украинского' },
  { code: 'de', name: 'Немецкий', nameEn: 'German', from: 'немецкого' },
  { code: 'es', name: 'Испанский', nameEn: 'Spanish', from: 'испанского' },
  { code: 'fr', name: 'Французский', nameEn: 'French', from: 'французского' },
  { code: 'tr', name: 'Турецкий', nameEn: 'Turkish', from: 'турецкого' },
  { code: 'zh', name: 'Китайский', nameEn: 'Chinese', from: 'китайского' },
]

const BY_CODE = new Map(TRANSLATION_LANGUAGES.map((language) => [language.code, language]))

// Язык мог прийти от определителя и не входить в список (сообщение на польском при
// русском интерфейсе — перевести его на русский модель, возможно, и сможет). Тогда
// подписываем кодом: честнее, чем молчать или подставлять чужое название.
export function languageFrom(code: string, ui: AppLanguage): string {
  const language = BY_CODE.get(code)
  if (!language) return code.toUpperCase()
  return ui === 'en' ? language.nameEn : language.from
}

export function languageName(code: string, ui: AppLanguage): string {
  const language = BY_CODE.get(code)
  if (!language) return code.toUpperCase()
  return ui === 'en' ? language.nameEn : language.name
}
