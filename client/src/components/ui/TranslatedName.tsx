import { useTranslatedName } from '../../i18n/translation'

// Название, придуманное пользователем — голосовая комната и подобное — на языке
// читателя.
//
// Отдельный компонент, а не хук на месте: названия почти всегда рисуются списком
// (`rooms.map`), а хук из цикла звать нельзя.
//
// data-i18n-skip обязателен: LanguageProvider переводит интерфейс подменой текстовых
// узлов по каталогу и обязан обходить пользовательские названия стороной — иначе
// комната «Войти» превратилась бы в «Sign in» ещё до всякого переводчика. Он же
// защищает подсказку с оригиналом от подмены по каталогу.
export default function TranslatedName({ name, className }: { name: string; className?: string }) {
  const { text, original, translated } = useTranslatedName(name)
  return (
    <span className={className} data-i18n-skip title={translated ? original : undefined}>
      {text}
    </span>
  )
}
