import { useEffect, useRef, useState } from 'react'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import './notificationWindow.css'

// Содержимое отдельного окна-плашки десктопной сборки (Tauri): то же, что человек
// видит внутри приложения, только поверх остальных окон — как в Telegram и Discord.
//
// Окно ничего не умеет само: ни сессии, ни ключей переписки здесь нет. Все действия
// уходят в главное окно (см. src-tauri/src/notify.rs), а оно уже отправляет ответ и
// отмечает прочитанным. Так во втором окне не заводится вторая копия авторизации.

interface ToastData {
  kind?: 'message' | 'call'
  id: string
  userId: string
  name: string
  avatarUrl: string | null
  text: string
  thread?: 'main' | 'secret'
}

const SHOW_MS = 8000

export default function NotificationWindow() {
  const [toast, setToast] = useState<ToastData | null>(null)
  const [reply, setReply] = useState('')
  const [sent, setSent] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  async function call(cmd: string, args?: Record<string, unknown>) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke(cmd, args)
    } catch {
      /* окно живёт только внутри оболочки — вне её просто ничего не делаем */
    }
  }

  function scheduleHide(ms = SHOW_MS) {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => void call('notify_hide'), ms)
  }

  useEffect(() => {
    let unlisten: (() => void) | undefined
    let unlistenClear: (() => void) | undefined
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event')
      // Окно спрятали (снаружи или отсюда) — забываем показанное, чтобы в следующий раз
      // не мелькнуло прошлое уведомление.
      unlistenClear = await listen('notify:clear', () => {
        setToast(null)
        setReply('')
        setSent(false)
      })
      unlisten = await listen<ToastData>('notify:data', (event) => {
        setToast(event.payload)
        setReply('')
        setSent(false)
        // Звонок сам не прячем: он живёт, пока звонят, и убирает плашку главное окно —
        // по отбою, по ответу или по истечении гудков. Спрятать её по таймеру значило бы
        // отнять у человека возможность взять трубку.
        if (event.payload.kind === 'call') {
          if (hideTimer.current) clearTimeout(hideTimer.current)
        } else {
          scheduleHide()
        }
      })
    })()
    return () => {
      unlisten?.()
      unlistenClear?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!toast) return null

  function act(action: string, text?: string) {
    void call('notify_action', {
      action: { action, userId: toast!.userId, text: text ?? '', thread: toast!.thread ?? 'main' }
    })
  }

  function open() {
    act('open')
    void call('notify_focus_main')
    void call('notify_hide')
  }

  function send() {
    const text = reply.trim()
    if (!text) return
    act('reply', text)
    setReply('')
    setSent(true)
    // Ответ отправлен — плашке незачем висеть, но подтверждение показать успеваем.
    scheduleHide(1400)
  }

  const isCall = toast.kind === 'call'

  if (isCall) {
    return (
      <div className="nw nw-call">
        <div className="nw-main nw-call-head">
          <Avatar name={toast.name} url={toast.avatarUrl} size={44} />
          <span className="nw-body">
            <span className="nw-call-label">Входящий звонок</span>
            <span className="nw-name">{toast.name}</span>
          </span>
        </div>
        <div className="nw-call-actions">
          <button
            type="button"
            className="nw-decline"
            onClick={() => {
              act('decline')
              void call('notify_hide')
            }}
          >
            <Icon name="leave" size={16} /> Отклонить
          </button>
          <button
            type="button"
            className="nw-accept"
            onClick={() => {
              act('accept')
              void call('notify_focus_main')
              void call('notify_hide')
            }}
          >
            <Icon name="phone" size={16} /> Принять
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="nw"
      onMouseEnter={() => hideTimer.current && clearTimeout(hideTimer.current)}
      onMouseLeave={() => scheduleHide(2500)}
    >
      <button type="button" className="nw-main" onClick={open} title="Открыть переписку">
        <Avatar name={toast.name} url={toast.avatarUrl} size={38} />
        <span className="nw-body">
          <span className="nw-name">{toast.name}</span>
          <span className="nw-text">{toast.text}</span>
        </span>
      </button>
      <button
        type="button"
        className="nw-x"
        aria-label="Скрыть"
        onClick={() => void call('notify_hide')}
      >
        <Icon name="close" size={14} />
      </button>

      {sent ? (
        <div className="nw-sent">
          <Icon name="check" size={14} /> Ответ отправлен
        </div>
      ) : (
        <form
          className="nw-reply"
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          <input
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            placeholder="Ответить…"
            aria-label={`Ответить: ${toast.name}`}
            maxLength={2000}
          />
          <button type="submit" aria-label="Отправить" disabled={!reply.trim()}>
            <Icon name="send" size={15} />
          </button>
        </form>
      )}

      <button
        type="button"
        className="nw-read"
        onClick={() => {
          act('read')
          void call('notify_hide')
        }}
      >
        Отметить прочитанным
      </button>
    </div>
  )
}
