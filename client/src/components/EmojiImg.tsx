import { useState } from 'react'
import { appleEmojiUrl } from '../lib/emoji'

// Эмодзи картинкой в стиле Apple (как в Telegram). Если картинки на CDN нет
// (редкая/новая последовательность) — откатываемся на системный глиф.
export default function EmojiImg({ em, className }: { em: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className={className}>{em}</span>
  return (
    <img
      className={'emoji-img' + (className ? ' ' + className : '')}
      src={appleEmojiUrl(em)}
      alt={em}
      draggable={false}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}
