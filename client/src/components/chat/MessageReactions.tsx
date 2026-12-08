import { useEffect, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import EmojiImg from '../EmojiImg'
import Avatar from '../ui/Avatar'
import { cx } from '../../lib/ui'
import { displayOf, formatReactionWhen } from '../../lib/format'
import type { DMReactionSummary } from '../../app/AppData'

// Сколько аватарок показываем в самой плашке. Остальные — в окне по правой кнопке:
// ряд из десяти физиономий растянул бы чип на полпузыря.
const MAX_CHIP_AVATARS = 3

function nameOfReactor(person: { username: string; displayName?: string | null }): string {
  return displayOf(person)
}

// Старые — слева, новые — справа: когда второй и третий ставят реакцию, их аватарка
// добавляется в правый край стопки, а не подменяет первую. Сортируем сами, не полагаясь
// на порядок из сокета/кэша: сервер уже шлёт по времени, но старый ответ или другой
// путь доставки мог прийти иначе.
function byReactionTime(a: { createdAt?: string | null }, b: { createdAt?: string | null }): number {
  const ta = a.createdAt ? Date.parse(a.createdAt) : 0
  const tb = b.createdAt ? Date.parse(b.createdAt) : 0
  return ta - tb
}

// Реакции сообщения: плашка с эмодзи и аватарками тех, кто поставил, вместо голого
// счётчика. Правой кнопкой по плашке — окно «кто поставил и когда».
export default function MessageReactions({
  reactions,
  onToggle
}: {
  reactions: DMReactionSummary[] | undefined
  onToggle: (emoji: string) => void
}) {
  const [details, setDetails] = useState<{ reaction: DMReactionSummary; x: number; y: number } | null>(null)

  useEffect(() => {
    if (!details) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDetails(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [details])

  if (!reactions?.length) return null

  function openDetailsAt(reaction: DMReactionSummary, clientX: number, clientY: number) {
    const reactors = reaction.reactors?.length ?? 0
    const width = 280
    const height = Math.min(320, 16 + Math.max(1, reactors) * 48)
    setDetails({
      reaction,
      x: Math.max(8, Math.min(clientX + 6, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(clientY + 6, window.innerHeight - height - 8)),
    })
  }
  function openDetails(event: MouseEvent<HTMLButtonElement>, reaction: DMReactionSummary) {
    // Меню сообщения под реакцией открывать не нужно: это отдельное окно.
    event.preventDefault()
    event.stopPropagation()
    openDetailsAt(reaction, event.clientX, event.clientY)
  }

  return (
    <div className="ms-reactions" aria-label="Реакции на сообщение">
      {reactions.map((reaction) => {
        const reactors = [...(reaction.reactors ?? [])].sort(byReactionTime)
        const shown = reactors.slice(0, MAX_CHIP_AVATARS)
        return (
          <button
            type="button"
            className={cx('ms-reaction', reaction.mine && 'mine')}
            key={reaction.emoji}
            title={reaction.mine ? 'Убрать реакцию' : 'Добавить реакцию'}
            aria-label={`${reaction.emoji} — ${reaction.count}. Нажмите, чтобы ${
              reaction.mine ? 'убрать' : 'добавить'
            } реакцию, правой кнопкой — кто поставил`}
            onClick={() => onToggle(reaction.emoji)}
            onContextMenu={(event) => openDetails(event, reaction)}
            onKeyDown={(event) => {
              // Контекстное меню с клавиатуры (Shift+F10 / клавиша Menu) открывает тот же список.
              if (!(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return
              event.preventDefault()
              const rect = event.currentTarget.getBoundingClientRect()
              openDetailsAt(reaction, rect.left, rect.bottom)
            }}
          >
            <EmojiImg em={reaction.emoji} />
            {shown.length > 0 ? (
              <span className="ms-reaction-people" aria-hidden="true">
                {shown.map((person, index) => (
                  <span
                    className="ms-reaction-person"
                    key={person.id}
                    data-reactor-id={person.id}
                    // Первый реактор — поверх, последующие ложатся сзади и правее:
                    // стопка растёт вправо, но не «наезжает» новыми лицами на первый.
                    style={{ zIndex: shown.length - index }}
                  >
                    <Avatar name={nameOfReactor(person)} url={person.avatarUrl} size={18} />
                  </span>
                ))}
              </span>
            ) : (
              // Старые ответы без списка реакторов — не теряем реакцию совсем.
              <b>{reaction.count}</b>
            )}
          </button>
        )
      })}
      {details &&
        createPortal(
          <>
            <div
              className="ms-ctx-backdrop"
              onClick={() => setDetails(null)}
              onContextMenu={(event) => {
                event.preventDefault()
                setDetails(null)
              }}
            />
            <div
              className="ms-ctx ms-reaction-pop"
              style={{ left: details.x, top: details.y }}
              role="dialog"
              aria-label="Кто поставил реакцию"
            >
              {[...(details.reaction.reactors ?? [])].sort(byReactionTime).map((person) => (
                <div className="ms-reaction-pop-row" key={person.id}>
                  <Avatar name={nameOfReactor(person)} url={person.avatarUrl} size={32} />
                  <div className="ms-reaction-pop-body">
                    <div className="ms-reaction-pop-name">{nameOfReactor(person)}</div>
                    <div className="ms-reaction-pop-when">{formatReactionWhen(person.createdAt)}</div>
                  </div>
                  <EmojiImg em={details.reaction.emoji} className="ms-reaction-pop-emoji" />
                </div>
              ))}
              {!details.reaction.reactors?.length && (
                <div className="ms-reaction-pop-empty">Пока никто не поставил</div>
              )}
            </div>
          </>,
          document.body
        )}
    </div>
  )
}
