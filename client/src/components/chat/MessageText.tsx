import type { MouseEvent, ReactNode } from 'react'
import { cx } from '../../lib/ui'
import { useLanguage } from '../../i18n/LanguageProvider'
import { useMessageTranslation } from '../../i18n/translation'
import { languageFrom } from '../../lib/translate/languages'
import './messageText.css'

// Текст сообщения с переводом на язык читателя.
//
// Отрисовку текста компонент на себя не берёт: у каждого чата свой набор аргументов
// renderContent (участники для упоминаний, каналы, обработчики кликов), и тащить их
// сюда пришлось бы шестью необязательными пропсами. Вместо этого страница передаёт
// готовую функцию отрисовки, а компонент решает только ЧТО ей скормить — оригинал
// или перевод.
//
// data-i18n-skip на тексте обязателен: LanguageProvider переводит интерфейс подменой
// текстовых узлов в DOM и обязан обходить пользовательский контент стороной.
//
// А вот СВОИ подписи берём из useLanguage напрямую, а не через тот же каталог. Две
// причины: подпись живёт внутри пузыря, который целиком помечен как пользовательский
// контент (в обсуждениях — ещё и через .th-post-content в USER_CONTENT_SELECTOR), так
// что подмена в DOM до неё не дотянется; и заводить в каталоге строку на каждый из
// восьми языков ради одной фразы незачем.
export default function MessageText({
  text,
  own,
  render,
  className,
}: {
  text: string
  own: boolean
  render: (text: string) => ReactNode
  className?: string
}) {
  const { language } = useLanguage()
  const { status, shown, showingOriginal, toggleOriginal, download } = useMessageTranslation(text, own)
  const en = language === 'en'

  // Пузырь сообщения сам ловит клики (меню, ответ по двойному клику) — иначе нажатие
  // на «Оригинал» заодно открывало бы контекстное меню.
  function keepInside(event: MouseEvent) {
    event.stopPropagation()
  }

  return (
    <>
      <span className={cx('msg-text', className)} data-i18n-skip>
        {render(shown)}
      </span>
      {status.kind === 'ready' && (
        <button
          type="button"
          className="msg-translation"
          data-i18n-skip
          onClick={(event) => {
            keepInside(event)
            toggleOriginal()
          }}
          onDoubleClick={keepInside}
          onMouseUp={keepInside}
        >
          {showingOriginal
            ? en
              ? 'Original · show translation'
              : 'Оригинал · показать перевод'
            : en
              ? `Translated from ${languageFrom(status.from, language)} · original`
              : `Перевод с ${languageFrom(status.from, language)} · оригинал`}
        </button>
      )}
      {status.kind === 'offer' && (
        <button
          type="button"
          className="msg-translation action"
          data-i18n-skip
          onClick={(event) => {
            keepInside(event)
            download()
          }}
          onDoubleClick={keepInside}
          onMouseUp={keepInside}
        >
          {en ? 'Translate' : 'Перевести'}
        </button>
      )}
      {status.kind === 'downloading' && (
        <span className="msg-translation muted" data-i18n-skip>
          {en ? 'Downloading translator… ' : 'Загрузка переводчика… '}
          {Math.round(status.progress * 100)}%
        </span>
      )}
      {status.kind === 'failed' && status.notify && (
        <span className="msg-translation muted" data-i18n-skip>
          {en ? 'Could not translate' : 'Не удалось перевести'}
        </span>
      )}
    </>
  )
}
