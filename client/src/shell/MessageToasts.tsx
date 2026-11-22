import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { useAppData, type MessageToast } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { renderPreview } from '../lib/format'
import { cx } from '../lib/ui'
import './messageToasts.css'

// Плашка «пришло сообщение» поверх интерфейса — когда приложение открыто, но переписка
// не та. Системное уведомление в этот момент показывать нельзя (человек и так смотрит
// в приложение), а знать о сообщении надо, и чаще всего хочется ответить одной строкой,
// не бросая того, чем занят. Отсюда и поле ответа прямо в плашке.
//
// Текст здесь настоящий: страница знает ключ переписки, поэтому расшифровка ей доступна
// (в отличие от системного уведомления, где видно только «🔒 Новое сообщение»).

const SHOW_MS = 8000

export default function MessageToasts() {
  const { messageToasts } = useAppData()
  if (messageToasts.length === 0) return null
  return (
    <div className="toasts" role="region" aria-label="Новые сообщения">
      {messageToasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  )
}

function ToastCard({ toast }: { toast: MessageToast }) {
  const { dismissMessageToast, sendDm, markDmRead, nameOf } = useAppData()
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  // Наведение — именно состояние, а не ref: таймер должен ЗАВОДИТЬСЯ ЗАНОВО, когда курсор
  // ушёл. С ref таймер срабатывал вхолостую («сейчас наведено — не прячем») и больше не
  // повторялся: плашка оставалась висеть навсегда, в том числе сразу после отправки ответа,
  // потому что курсор стоял на кнопке.
  const [hovered, setHovered] = useState(false)

  // Плашка уезжает сама, но не выдёргивается из-под рук: пока в ней пишут ответ или
  // держат курсор, таймер не идёт. Иначе набранный текст исчезал бы на полуслове.
  useEffect(() => {
    if (sending || hovered || reply.trim()) return
    const timer = setTimeout(() => setLeaving(true), sent ? 1200 : SHOW_MS)
    return () => clearTimeout(timer)
  }, [reply, sending, sent, hovered])

  // Ждём конец анимации ухода, иначе плашка исчезала бы рывком.
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => dismissMessageToast(toast.id), 220)
    return () => clearTimeout(timer)
  }, [leaving, dismissMessageToast, toast.id])

  const name = nameOf(toast.user)
  // Только пока звонок раскрыт: свёрнутый до плашки звонок человек убрал сам, и
  // разворачивать его во весь экран из-за сообщения — не то, чего он просил.
  const inCallWithSender = voice.callPeer?.id === toast.user.id && voice.callExpanded

  function open() {
    markDmRead(toast.user.id, toast.thread)
    dismissMessageToast(toast.id)
    // Пишет тот, с кем сейчас говоришь? Его переписка есть прямо в звонке — открываем
    // её там. Ронять ради одной строчки весь экран звонка (и уходить со звонка на
    // страницу переписки) незачем: разговор продолжается.
    if (inCallWithSender) {
      voice.setCallChatOpen(true)
      return
    }
    // Пишет кто-то другой — идём в обычную переписку. Полноэкранный звонок сворачивается
    // сам при СМЕНЕ маршрута (см. CallScreen), но плашка сплошь и рядом ведёт в тот
    // диалог, на котором приложение и так стоит — просто он спрятан за звонком. Тогда
    // маршрут не менялся, звонок оставался во весь экран, и нажатие на плашку выглядело
    // как «ничего не произошло».
    voice.setCallExpanded(false)
    // Секретное сообщение открывает именно секретный поток: без ?thread=secret
    // маршрут сваливается в обычный чат, и ответ оттуда уходит открытым текстом.
    void nav(`/messages/${toast.user.id}${toast.thread === 'secret' ? '?thread=secret' : ''}`)
  }

  async function send() {
    const text = reply.trim()
    if (!text || sending) return
    setSending(true)
    setFailed(null)
    try {
      // Поток тот же, откуда пришло сообщение: ответ на секретное сообщение
      // шифруется и уходит в секретный поток, а не открытым текстом в main.
      await sendDm(toast.user, text, undefined, undefined, undefined, undefined, toast.thread)
      // Ответили — значит прочитали: держать диалог непрочитанным после этого странно.
      markDmRead(toast.user.id, toast.thread)
      setReply('')
      setSent(true)
    } catch (error) {
      // Отправка отсюда падает по тем же причинам, что и из переписки (нет связи,
      // не открыт ключ шифрования). Молчать нельзя: человек решит, что ответ ушёл,
      // а он не ушёл. Текст оставляем в поле — его не придётся набирать заново.
      setFailed(error instanceof Error ? error.message : 'Не удалось отправить')
    } finally {
      setSending(false)
    }
  }

  return (
    <div
      className={cx('toast', leaving && 'leaving')}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button type="button" className="toast-main" onClick={open} title="Открыть переписку">
        <Avatar name={name} url={toast.user.avatarUrl} size={38} />
        <span className="toast-body">
          <span className="toast-name">{name}</span>
          <span className="toast-text">
            {toast.text ? renderPreview(toast.text, toast.id) : toast.attachment || 'Новое сообщение'}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="toast-x"
        aria-label="Скрыть"
        onClick={() => setLeaving(true)}
      >
        <Icon name="close" size={14} />
      </button>

      {sent ? (
        <div className="toast-sent">
          <Icon name="check" size={14} /> Ответ отправлен
        </div>
      ) : (
        <form
          className="toast-reply"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <input
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            placeholder="Ответить…"
            aria-label={`Ответить: ${name}`}
            maxLength={2000}
            disabled={sending}
          />
          <button type="submit" aria-label="Отправить" disabled={!reply.trim() || sending}>
            <Icon name="send" size={15} />
          </button>
        </form>
      )}
      {failed && <div className="toast-failed">{failed}</div>}

      <button
        type="button"
        className="toast-read"
        onClick={() => {
          markDmRead(toast.user.id, toast.thread)
          setLeaving(true)
        }}
      >
        Отметить прочитанным
      </button>
    </div>
  )
}
