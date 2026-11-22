import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppData } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import {
  desktopNotificationsAvailable,
  hideDesktopToast,
  onDesktopToastAction,
  type DesktopToastAction,
} from '../lib/platform/desktopNotifications'

// Мост между окном-плашкой десктопной сборки и приложением.
//
// Плашка живёт в отдельном окне и намеренно ничего не умеет сама: ни сессии, ни ключей
// переписки там нет. Она присылает сюда «ответить / прочитано / открыть», а выполняет
// их главное окно — то самое, где всё это уже есть.

export default function DesktopToastBridge() {
  const { sendDm, markDmRead, friends, conversations } = useAppData()
  const voice = useVoiceCtx()
  const nav = useNavigate()

  // Обработчик держим в ref и подписываемся ОДИН раз. Контекст голоса и список
  // диалогов меняются на каждое сообщение, и подписка «по зависимостям» пересоздавалась
  // бы постоянно — а в момент между отпиской и подпиской нажатие в плашке пропало бы.
  const handler = useRef<(action: DesktopToastAction) => void>(() => {})
  useEffect(() => {
    handler.current = (action: DesktopToastAction) => {
      const peer =
        friends.find((f) => f.id === action.userId) ||
        conversations.find((c) => c.user.id === action.userId)?.user
      if (action.action === 'accept') {
        voice.acceptCall()
        return
      }
      if (action.action === 'decline') {
        voice.declineCall()
        return
      }
      if (action.action === 'read') {
        markDmRead(action.userId, action.thread === 'secret' ? 'secret' : 'main')
        return
      }
      if (action.action === 'open') {
        const thread = action.thread === 'secret' ? 'secret' : 'main'
        markDmRead(action.userId, thread)
        // Пишет собеседник по звонку — его переписка открывается прямо в звонке.
        if (voice.callPeer?.id === action.userId && voice.callExpanded) {
          voice.setCallChatOpen(true)
          return
        }
        // Иначе как и у плашки внутри приложения: полноэкранный звонок сворачивается по
        // СМЕНЕ маршрута, а переписка нередко та же самая — просто спрятана за звонком.
        voice.setCallExpanded(false)
        // Секретное сообщение — в секретный поток, иначе маршрут откроет обычный чат.
        void nav(`/messages/${action.userId}${thread === 'secret' ? '?thread=secret' : ''}`)
        return
      }
      if (action.action === 'reply' && action.text.trim() && peer) {
        const thread = action.thread === 'secret' ? 'secret' : 'main'
        void sendDm(peer, action.text.trim(), undefined, undefined, undefined, undefined, thread)
          .then(() => markDmRead(action.userId, thread))
          .catch(() => {
            // Ответ не ушёл (нет связи, не открыт ключ) — открываем переписку, чтобы
            // человек увидел это сам, а не считал сообщение отправленным. Тоже в свой
            // поток: после неудачного секретного ответа человек продолжает писать
            // открытый текст уже осознанно, видя перед собой секретный чат.
            void nav(`/messages/${action.userId}${thread === 'secret' ? '?thread=secret' : ''}`)
          })
      }
    }
  }, [conversations, friends, markDmRead, nav, sendDm, voice])

  useEffect(() => {
    if (!desktopNotificationsAvailable()) return
    let stop: (() => void) | undefined
    let cancelled = false
    void onDesktopToastAction((action) => handler.current(action)).then((off) => {
      if (cancelled) off()
      else stop = off
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [])

  // Вернулись в приложение — плашка больше не нужна: человек уже здесь.
  useEffect(() => {
    if (!desktopNotificationsAvailable()) return
    const onFocus = () => void hideDesktopToast()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  return null
}
