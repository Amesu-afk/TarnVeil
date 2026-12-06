import { Capacitor } from '@capacitor/core'
import notificationUrl from '../assets/sounds/notification.mp3'
import ringtoneUrl from '../assets/sounds/ringtone.mp3'
import callEndUrl from '../assets/sounds/call-end.wav'

// Звуки приложения: уведомления, входящий звонок и короткий сигнал завершения.
// Держим по одному <audio> на звук, чтобы не создавать элемент на каждое событие.

let notifAudio: HTMLAudioElement | null = null
let lastNotifAt = 0
let callEndAudio: HTMLAudioElement | null = null
let callEndPlayback = 0

function ensureCallEndAudio(): HTMLAudioElement {
  if (!callEndAudio) {
    callEndAudio = new Audio(callEndUrl)
    callEndAudio.volume = 0.55
  }
  return callEndAudio
}

function ensureNotifAudio(): HTMLAudioElement {
  if (!notifAudio) {
    notifAudio = new Audio(notificationUrl)
    notifAudio.volume = 0.5
  }
  return notifAudio
}

// Мобильные WebView (в т.ч. Android-сборка) блокируют автоплей до ПЕРВОГО жеста
// пользователя: без «разблокировки» notifAudio.play() на сокет-событии тихо падает, и
// звук уведомления не слышен. По первому касанию/клику проигрываем звуки без звука
// (muted) и ставим на паузу — этого хватает, чтобы дальше play() по событию работал.
let audioUnlocked = false
function unlockAudio() {
  if (audioUnlocked) return
  audioUnlocked = true
  const callEndVersion = callEndPlayback
  for (const el of [ensureNotifAudio(), ensureRingAudio(), ensureCallEndAudio()]) {
    const prevMuted = el.muted
    el.muted = true
    void el
      .play()
      .then(() => {
        // Разблокировка не должна глушить рингтон, который уже успел зазвонить по-настоящему:
        // play() резолвится асинхронно, и этот pause мог бы прилететь ПОСЛЕ startRingtone().
        if ((el === ringAudio && ringWanted) || (el === callEndAudio && callEndPlayback !== callEndVersion)) {
          el.muted = prevMuted
          return
        }
        el.pause()
        el.currentTime = 0
        el.muted = prevMuted
      })
      .catch(() => {
        el.muted = prevMuted
      })
  }
}
if (typeof window !== 'undefined') {
  const opts = { once: true, capture: true } as const
  window.addEventListener('pointerdown', unlockAudio, opts)
  window.addEventListener('touchstart', unlockAudio, opts)
  window.addEventListener('keydown', unlockAudio, opts)
}

// «Поп» уведомления. Троттлинг: при пачке сообщений подряд звучит не чаще раза в 1.5 с.
// play() может упасть из-за автоплей-политики (до первого жеста) — игнорируем.
export function playNotification(systemNotificationExpected = false) {
  // Direct messages also arrive through FCM on Android. Let the notification
  // channel play one reliable sound instead of playing a second WebView sound.
  if (systemNotificationExpected && Capacitor.isNativePlatform()) return
  const now = Date.now()
  if (now - lastNotifAt < 1500) return
  lastNotifAt = now
  const audio = ensureNotifAudio()
  audio.currentTime = 0
  void audio.play().catch(() => {
    // A rejected WebView autoplay must not suppress the next real attempt.
    if (lastNotifAt === now) lastNotifAt = 0
  })
}

let ringAudio: HTMLAudioElement | null = null
// Хотим ли мы сейчас слышать рингтон. Источник правды — этот флаг, а не состояние
// элемента: play() асинхронный, и pause(), поставленный до фактического старта, не всегда
// отменяет уже запрошенное воспроизведение. Для зацикленного (loop) рингтона такая гонка
// означала звон до перезагрузки страницы, поэтому любой старт, которого мы больше не
// хотим, глушится обработчиком 'play'.
let ringWanted = false

function ensureRingAudio(): HTMLAudioElement {
  if (!ringAudio) {
    ringAudio = new Audio(ringtoneUrl)
    ringAudio.loop = true
    ringAudio.volume = 0.6
    ringAudio.addEventListener('play', () => {
      if (ringWanted || !ringAudio) return
      ringAudio.pause()
      ringAudio.currentTime = 0
    })
  }
  return ringAudio
}

// Рингтон входящего звонка — играет по кругу, пока звонок не принят/отклонён/отменён.
// Возвращает, удалось ли реально начать воспроизведение: до первого жеста браузер
// блокирует автоплей, и тогда UI обязан предложить «включить звонок» одним нажатием.
export function startRingtone(): Promise<boolean> {
  ringWanted = true
  const audio = ensureRingAudio()
  // Разблокировка автоплея проигрывает рингтон в muted — если её промис ещё не успел
  // вернуть звук, звонок пришёл бы беззвучным.
  audio.muted = false
  audio.currentTime = 0
  return audio.play().then(() => true, () => false)
}

export function stopRingtone() {
  ringWanted = false
  if (!ringAudio) return
  ringAudio.pause()
  ringAudio.currentTime = 0
}

// «Цифровой отбой», вариант 7.
// Исходник — scripts/generate-call-end-sound.mjs (digital).
// Сбой автоплея не должен мешать завершению звонка.
export function playCallEnd() {
  callEndPlayback += 1
  const audio = ensureCallEndAudio()
  audio.muted = false
  audio.currentTime = 0
  void audio.play().catch(() => {})
}
