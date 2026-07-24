// Цитата сообщения, на которое отвечают, внутри пузыря. Клик — прокрутка к оригиналу.
// Текст превью считает вызывающая страница: в группах он различает голосовые сообщения,
// в личке — нет (см. lib/dmMessages и lib/groupDmMessages).
export default function ReplyQuote({
  name,
  preview,
  onClick
}: {
  name: string
  preview: string
  onClick: () => void
}) {
  return (
    <button type="button" className="ms-reply-quote" onClick={onClick}>
      <strong>{name}</strong>
      <span>{preview}</span>
    </button>
  )
}
