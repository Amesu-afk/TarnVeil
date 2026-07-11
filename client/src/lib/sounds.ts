import notificationUrl from '../assets/sounds/notification.mp3'
import ringtoneUrl from '../assets/sounds/ringtone.mp3'

// Звуки приложения: короткий «поп» на уведомления и зацикленный рингтон входящего звонка.
// Держим по одному <audio> на звук, чтобы не создавать элемент на каждое событие.

let notifAudio: HTMLAudioElement | null = null
let lastNotifAt = 0

// «Поп» уведомления. Троттлинг: при пачке сообщений подряд звучит не чаще раза в 1.5 с.
// play() может упасть из-за автоплей-политики (до первого клика по странице) — игнорируем.
export function playNotification() {
  const now = Date.now()
  if (now - lastNotifAt < 1500) return
  lastNotifAt = now
  if (!notifAudio) {
    notifAudio = new Audio(notificationUrl)
    notifAudio.volume = 0.5
  }
  notifAudio.currentTime = 0
  void notifAudio.play().catch(() => {})
}

let ringAudio: HTMLAudioElement | null = null

// Рингтон входящего звонка — играет по кругу, пока звонок не принят/отклонён/отменён.
export function startRingtone() {
  if (!ringAudio) {
    ringAudio = new Audio(ringtoneUrl)
    ringAudio.loop = true
    ringAudio.volume = 0.6
  }
  ringAudio.currentTime = 0
  void ringAudio.play().catch(() => {})
}

export function stopRingtone() {
  if (!ringAudio) return
  ringAudio.pause()
  ringAudio.currentTime = 0
}
