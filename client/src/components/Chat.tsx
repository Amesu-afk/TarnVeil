import {
  useEffect,
  useRef,
  useState,
  Fragment,
  useMemo,
  type FormEvent,
  type ChangeEvent,
  type ClipboardEvent,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type ReactNode
} from 'react'
import { api, fileUrl } from '../lib/api'
import { Capacitor } from '@capacitor/core'
import { downscaleImage } from '../lib/image'
import { connectSocket, getSocket, disconnectSocket } from '../lib/socket'
import { initPush, stopPush, onPushTap } from '../lib/push'
import { useVoice, type AudioProcessing } from '../lib/useVoice'
import type { Track } from 'livekit-client'

interface NamedUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  lastSeenAt?: string | null
}
interface User {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  isAdmin?: boolean
}
export interface Channel {
  id: string
  name: string
  type: 'text' | 'voice'
  categoryId?: string | null
  isPrivate?: boolean
}

export interface Category {
  id: string
  name: string
}

export interface Server {
  id: string
  name: string
  ownerId: string
  channels: Channel[]
  categories?: Category[]
  members: NamedUser[]
}
interface Attachment {
  url: string
  name: string
  type: string
  size: number
}
interface Message {
  id: string
  content: string
  channelId: string
  createdAt: string
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  author: NamedUser
}
interface VoiceMember {
  socketId: string
  userId: string
  username: string
  displayName?: string | null
}
type VoiceState = Record<string, VoiceMember[]>

interface AdminUser {
  id: string
  username: string
  createdAt: string
  _count: { messages: number; ownedServers: number; memberships: number }
}

type Friend = NamedUser
interface FriendRequest {
  id: string
  user: NamedUser
}
interface Conversation {
  user: NamedUser
  lastContent: string
  lastAt: string
}
interface DMMessage {
  id: string
  content: string
  createdAt: string
  senderId: string
  recipientId?: string
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  sender: NamedUser
  recipient?: NamedUser
}

type ModalType =
  | 'server'
  | 'channel'
  | 'join'
  | 'invite'
  | 'deleteServer'
  | 'renameServer'
  | 'channelSettings'
  | 'adminUsers'
  | 'changePassword'
  | 'settings'
  | 'addToCall'

// Набор смайлов для быстрой вставки
const EMOJIS = ['😀','😂','😅','😊','😍','😎','🤔','😢','😡','👍','👎','🙏','🔥','🎉','❤️','💯','✅','❌','👀','🚀','🥳','😴','🤝','💪','🙌','🤩','😜','😱','🤯','🫡','👋','🍕','☕','🎮','😭','🥺','😉','🤣','💀','✨']

interface Props {
  token: string
  user: User
  onLogout: () => void
  onUserUpdate: (user: User) => void
}

function avatarColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash)
  return `hsl(${Math.abs(hash) % 360}, 60%, 50%)`
}
function initial(name: string): string {
  return name.slice(0, 1).toUpperCase()
}
function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}
function formatDate(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Сегодня'
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`
}
// Имя для отображения: ник, если задан, иначе логин
function displayOf(u: { username: string; displayName?: string | null }): string {
  return u.displayName || u.username
}
// «Был(а) в сети» — относительное время
function formatLastSeen(iso?: string | null): string {
  if (!iso) return 'не в сети'
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'был(а) только что'
  const min = Math.floor(sec / 60)
  if (min < 60) return `был(а) ${min} мин назад`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `был(а) ${hr} ч назад`
  const d = new Date(iso)
  const yest = new Date()
  yest.setDate(yest.getDate() - 1)
  if (d.toDateString() === yest.toDateString()) return 'был(а) вчера'
  return 'был(а) ' + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}

// Иконки — inline SVG (без сторонних зависимостей)
function IconHome() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="23"
      height="23"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 10.5 12 4l8 6.5" />
      <path d="M6 9.8V20h4v-5.5h4V20h4V9.8" />
    </svg>
  )
}
function IconPeople() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M16 11c1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3 1.34 3 3 3Zm-8 0c1.66 0 3-1.34 3-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13Zm8 0c-.29 0-.62.02-.97.05C16.19 13.89 17 15.02 17 16.5V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z" />
    </svg>
  )
}
function IconPersonAdd() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
      <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4Zm-9-1V8H4v3H1v2h3v3h2v-3h3v-2H6Zm9 3c-2.67 0-8 1.34-8 4v3h16v-3c0-2.66-5.33-4-8-4Z" />
    </svg>
  )
}
function IconChat() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2Zm-3 9H7V9h10v2Zm0-3H7V6h10v2Z" />
    </svg>
  )
}
function IconPhone() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.18Z" />
    </svg>
  )
}
function IconTrash() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z" />
    </svg>
  )
}
function IconSettings() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M19.14 12.94a7.49 7.49 0 0 0 0-1.88l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7 7 0 0 0-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.69 8.84a.5.5 0 0 0 .12.64l2.03 1.58a7.49 7.49 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.14.24.43.32.68.22l2.39-.96c.49.38 1.03.7 1.62.94l.36 2.54c.04.24.25.42.5.42h3.84c.25 0 .46-.18.5-.42l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.25.1.54.02.68-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" />
    </svg>
  )
}

function IconSearch() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5Zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14Z" />
    </svg>
  )
}
function IconPin() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M16 9V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v5a3 3 0 0 1-3 3v2h5.97v7l1 1 1-1v-7H19v-2a3 3 0 0 1-3-3Z" />
    </svg>
  )
}
function IconBell() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm6.29-6.3L17 14.4V11a5 5 0 0 0-4-4.9V5a1 1 0 0 0-2 0v1.1A5 5 0 0 0 7 11v3.4l-1.29 1.3a1 1 0 0 0 .7 1.7h11.18a1 1 0 0 0 .7-1.7Z" />
    </svg>
  )
}
function IconDots() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm12 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm-6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z" />
    </svg>
  )
}
function IconPlusCircle() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 11h-4v4h-2v-4H7v-2h4V7h2v4h4Z" />
    </svg>
  )
}
function IconSmiley() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="9" cy="10" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none" />
      <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" strokeLinecap="round" />
    </svg>
  )
}
function IconBellOff() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M7 11a5 5 0 0 1 1-3l8.9 8.98H6.41a1 1 0 0 1-.7-1.7L7 14.4V11Zm10 3.4 1.29 1.3a1 1 0 0 1-.06.06L17 14.76V11a5 5 0 0 0-4-4.9V5a1 1 0 0 0-2 0v1.1a5 5 0 0 0-1.6.62L17 14.4ZM12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22ZM3.3 2 2 3.3 20.7 22 22 20.7 3.3 2Z" />
    </svg>
  )
}
function IconMic() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" />
    </svg>
  )
}
function IconMicOff() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M15 11V5a3 3 0 0 0-5.94-.6L15 10.34V11ZM4.27 3 3 4.27l6 6V11a3 3 0 0 0 3.69 2.92l1.79 1.79c-.43.18-.89.29-1.48.29a5 5 0 0 1-5-5H5a7 7 0 0 0 6 6.92V21h2v-3.08c.64-.09 1.25-.27 1.81-.54L19.73 21 21 19.73 4.27 3Z" />
    </svg>
  )
}
function IconHeadphones() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M12 3a9 9 0 0 0-9 9v6a3 3 0 0 0 3 3h1v-8H5v-1a7 7 0 0 1 14 0v1h-2v8h1a3 3 0 0 0 3-3v-6a9 9 0 0 0-9-9Z" />
    </svg>
  )
}
function IconDeafen() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M12 3a9 9 0 0 0-9 9v6a3 3 0 0 0 3 3h1v-8H5v-1a7 7 0 0 1 14 0v1h-2v8h1a3 3 0 0 0 3-3v-6a9 9 0 0 0-9-9Z" />
      <path d="M3.3 2 21 19.7l-1.4 1.4L1.9 3.4 3.3 2Z" />
    </svg>
  )
}
function IconVideo() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4Z" />
    </svg>
  )
}
function IconScreenShare() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M20 3H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h6v2H8v2h8v-2h-2v-2h6a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 13H4V5h16v11Zm-9-3 4-3-4-3v6Z" />
    </svg>
  )
}
// «Отключиться» от голоса — стрелка, выходящая из дверного проёма (logout)
function IconLeave() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M16 13v-2H7V8l-5 4 5 4v-3h9Zm3-10H9a2 2 0 0 0-2 2v3h2V5h10v14H9v-3H7v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z" />
    </svg>
  )
}

// Длительность разговора: мм:сс (или ч:мм:сс после часа)
function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// Маскот сервера — машущий «призрак»
function MascotWave() {
  return (
    <svg className="welcome-mascot" viewBox="0 0 150 150" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M118 18l2.6 7 7 2.6-7 2.6-2.6 7-2.6-7-7-2.6 7-2.6 2.6-7z" fill="#c4b5fd" opacity="0.9" />
      <circle cx="24" cy="48" r="3.5" fill="#a78bfa" opacity="0.7" />
      <circle cx="134" cy="74" r="3" fill="#7c9cff" opacity="0.6" />
      <g transform="translate(26,40)">
        <path d="M74 40q26-10 22-44" fill="none" stroke="#8b6dff" strokeWidth="13" strokeLinecap="round" />
        <circle cx="95" cy="-6" r="9" fill="#8b6dff" />
        <path d="M0 86V46a40 40 0 0 1 80 0v40q-10 9-20 0-10-9-20 0-10 9-20 0z" fill="#8b6dff" />
        <circle cx="29" cy="48" r="7" fill="#fff" />
        <circle cx="53" cy="48" r="7" fill="#fff" />
        <circle cx="30" cy="50" r="3" fill="#1a1228" />
        <circle cx="54" cy="50" r="3" fill="#1a1228" />
        <path d="M33 63q8 8 16 0" fill="none" stroke="#1a1228" strokeWidth="3.2" strokeLinecap="round" />
        <circle cx="19" cy="62" r="5" fill="#fff" opacity="0.22" />
        <circle cx="63" cy="62" r="5" fill="#fff" opacity="0.22" />
      </g>
    </svg>
  )
}

// Пустое состояние списка друзей: иллюстрация + призыв добавить друга
function FriendsEmpty({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="friends-empty">
      <svg className="friends-empty-art" viewBox="0 0 240 170" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M120 14l3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8z" fill="#c4b5fd" />
        <path d="M44 40l2.4 6 6 2.4-6 2.4-2.4 6-2.4-6-6-2.4 6-2.4 2.4-6z" fill="#8b6dff" opacity="0.85" />
        <path d="M196 34l2.4 6 6 2.4-6 2.4-2.4 6-2.4-6-6-2.4 6-2.4 2.4-6z" fill="#5b8cff" opacity="0.85" />
        <circle cx="58" cy="150" r="3" fill="#7c9cff" opacity="0.6" />
        <circle cx="188" cy="148" r="3.5" fill="#a78bfa" opacity="0.6" />
        <g transform="translate(40,42)">
          <path d="M72 44q24-16 12-40" fill="none" stroke="#7c5cff" strokeWidth="12" strokeLinecap="round" />
          <circle cx="86" cy="6" r="8" fill="#7c5cff" />
          <path d="M0 86V46a40 40 0 0 1 80 0v40q-10 9-20 0-10-9-20 0-10 9-20 0z" fill="#7c5cff" />
          <circle cx="29" cy="48" r="6.5" fill="#fff" />
          <circle cx="53" cy="48" r="6.5" fill="#fff" />
          <circle cx="30" cy="49" r="2.8" fill="#171722" />
          <circle cx="54" cy="49" r="2.8" fill="#171722" />
          <path d="M34 62q7 7 14 0" fill="none" stroke="#171722" strokeWidth="3" strokeLinecap="round" />
          <circle cx="20" cy="60" r="4.5" fill="#fff" opacity="0.22" />
          <circle cx="62" cy="60" r="4.5" fill="#fff" opacity="0.22" />
        </g>
        <g transform="translate(200,42) scale(-1,1)">
          <path d="M72 44q24-16 12-40" fill="none" stroke="#5b8cff" strokeWidth="12" strokeLinecap="round" />
          <circle cx="86" cy="6" r="8" fill="#5b8cff" />
          <path d="M0 86V46a40 40 0 0 1 80 0v40q-10 9-20 0-10-9-20 0-10 9-20 0z" fill="#5b8cff" />
          <circle cx="29" cy="48" r="6.5" fill="#fff" />
          <circle cx="53" cy="48" r="6.5" fill="#fff" />
          <circle cx="30" cy="49" r="2.8" fill="#171722" />
          <circle cx="54" cy="49" r="2.8" fill="#171722" />
          <path d="M34 62q7 7 14 0" fill="none" stroke="#171722" strokeWidth="3" strokeLinecap="round" />
        </g>
      </svg>
      <div className="friends-empty-title">Друзья делают общение лучше!</div>
      <div className="friends-empty-text">
        Добавляйте друзей по логину или выбирайте из списка, чтобы начать общаться и вместе проводить время.
      </div>
      <button className="primary friends-empty-btn" onClick={onAdd}>
        <IconPersonAdd />
        Добавить друга
      </button>
    </div>
  )
}

// Видео-дорожка LiveKit в <video> (камера/демонстрация). Подключаем один раз на дорожку.
function CallVideo({ track, mirror, className }: { track: Track; mirror?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    track.attach(el)
    return () => {
      track.detach(el)
    }
  }, [track])
  return (
    <video ref={ref} className={className} autoPlay playsInline muted style={mirror ? { transform: 'scaleX(-1)' } : undefined} />
  )
}

// Качество связи LiveKit → подпись и цвет
function qualityLabel(q: string | null): { text: string; sub: string; cls: string } {
  switch (q) {
    case 'excellent':
      return { text: 'Отличное', sub: 'Стабильное соединение', cls: 'good' }
    case 'good':
      return { text: 'Хорошее', sub: 'Стабильное соединение', cls: 'good' }
    case 'poor':
      return { text: 'Слабое', sub: 'Возможны помехи', cls: 'poor' }
    case 'lost':
      return { text: 'Потеряно', sub: 'Связь потеряна', cls: 'lost' }
    default:
      return { text: 'Соединение…', sub: 'Подключаемся', cls: '' }
  }
}

// Текст сообщения с кликабельными ссылками и упоминаниями: URL → <a>, <@id> → подсвеченный @ник, <#id> → канал, <@&role> → роль
function linkify(
  text: string,
  members?: Map<string, NamedUser>,
  channels?: Map<string, { id: string; name: string; serverId: string }>,
  onChannelClick?: (channelId: string, serverId: string) => void
): ReactNode[] {
  return text.split(/(https?:\/\/[^\s]+|<@[a-zA-Z0-9_-]+>|<#[a-zA-Z0-9_-]+>|<@&[a-zA-Z0-9_-]+>)/g).map((part, i) => {
    if (/^https?:\/\//.test(part)) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noreferrer noopener"
          className="msg-link"
          onClick={(e) => e.stopPropagation()}
        >
          {part}
        </a>
      )
    }
    const mentionMatch = part.match(/^<@([a-zA-Z0-9_-]+)>$/)
    if (mentionMatch) {
      const u = members?.get(mentionMatch[1])
      return (
        <span key={i} className="mention" data-userid={mentionMatch[1]}>
          @{u ? displayOf(u) : 'неизвестный'}
        </span>
      )
    }
    const channelMention = part.match(/^<#([a-zA-Z0-9_-]+)>$/)
    if (channelMention) {
      const chan = channels?.get(channelMention[1])
      if (chan) {
        return (
          <span
            key={i}
            className="mention channel-mention"
            style={{ cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation()
              onChannelClick?.(chan.id, chan.serverId)
            }}
          >
            #{chan.name}
          </span>
        )
      }
      return <span key={i} className="mention">#удаленный-канал</span>
    }
    const roleMention = part.match(/^<@&([a-zA-Z0-9_-]+)>$/)
    if (roleMention) {
      const role = roleMention[1]
      let label = role
      if (role === 'owner') label = 'владелец'
      else if (role === 'admin') label = 'админ'
      else if (role === 'moderator') label = 'модератор'
      else if (role === 'member') label = 'участник'
      return (
        <span key={i} className="mention role-mention">
          @{label}
        </span>
      )
    }
    return <Fragment key={i}>{part}</Fragment>
  })
}

// Заменяет человекочитаемые @username и @роль на <@userId> и <@&roleId> перед отправкой на бэкенд
function replaceMentionsWithIds(text: string, members: NamedUser[]): string {
  let result = text
  
  // 1. Сначала заменяем роли
  const roles = [
    { label: 'владелец', id: 'owner' },
    { label: 'админ', id: 'admin' },
    { label: 'модератор', id: 'moderator' },
    { label: 'участник', id: 'member' },
    { label: 'owner', id: 'owner' },
    { label: 'admin', id: 'admin' },
    { label: 'moderator', id: 'moderator' },
    { label: 'member', id: 'member' }
  ]
  for (const r of roles) {
    const regex = new RegExp(`@${r.label}\\b`, 'g')
    result = result.replace(regex, `<@&${r.id}>`)
  }

  // 2. Затем заменяем участников
  const sorted = [...members].sort((a, b) => b.username.length - a.username.length)
  for (const m of sorted) {
    const regex = new RegExp(`@${m.username}\\b`, 'g')
    result = result.replace(regex, `<@${m.id}>`)
  }
  return result
}

// Аватар: картинка, если задана, иначе цветная буква. children — статус-точка поверх.
function Avatar({
  name,
  url,
  className,
  children
}: {
  name: string
  url?: string | null
  className?: string
  children?: ReactNode
}) {
  return (
    <div className={className} style={url ? undefined : { background: avatarColor(name) }}>
      {url ? <img className="avatar-img" src={fileUrl(url)} alt="" /> : initial(name)}
      {children}
    </div>
  )
}

// Кроп/зум аватарки: перетаскивание + слайдер зума; на выходе квадратный JPEG для круглого аватара.
function AvatarCropper({
  src,
  busy,
  onCancel,
  onSave
}: {
  src: string
  busy: boolean
  onCancel: () => void
  onSave: (blob: Blob) => void
}) {
  const BOX = 240
  const OUT = 256
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const drag = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null)

  useEffect(() => {
    const im = new Image()
    im.onload = () => {
      imgRef.current = im
      setNat({ w: im.naturalWidth, h: im.naturalHeight })
    }
    im.src = src
  }, [src])

  const base = nat ? Math.max(BOX / nat.w, BOX / nat.h) : 1
  const eff = base * zoom
  const drawW = nat ? nat.w * eff : BOX
  const drawH = nat ? nat.h * eff : BOX
  const maxX = Math.max(0, (drawW - BOX) / 2)
  const maxY = Math.max(0, (drawH - BOX) / 2)
  const cx = Math.min(maxX, Math.max(-maxX, pos.x))
  const cy = Math.min(maxY, Math.max(-maxY, pos.y))
  const left = BOX / 2 - drawW / 2 + cx
  const top = BOX / 2 - drawH / 2 + cy

  function down(e: ReactPointerEvent) {
    drag.current = { sx: e.clientX, sy: e.clientY, px: cx, py: cy }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: ReactPointerEvent) {
    if (!drag.current) return
    setPos({ x: drag.current.px + (e.clientX - drag.current.sx), y: drag.current.py + (e.clientY - drag.current.sy) })
  }
  function up() {
    if (drag.current) {
      drag.current = null
      setPos({ x: cx, y: cy })
    }
  }

  function save() {
    const im = imgRef.current
    if (!im) return
    const k = OUT / BOX
    const canvas = document.createElement('canvas')
    canvas.width = OUT
    canvas.height = OUT
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#0c0c12'
    ctx.fillRect(0, 0, OUT, OUT)
    ctx.drawImage(im, left * k, top * k, drawW * k, drawH * k)
    canvas.toBlob((b) => b && onSave(b), 'image/jpeg', 0.9)
  }

  return (
    <div className="modal-overlay" onClick={busy ? undefined : onCancel}>
      <div className="modal avatar-cropper" onClick={(e) => e.stopPropagation()}>
        <h2>Аватарка</h2>
        <p className="hint-text">Перетащите картинку и подберите масштаб под круг.</p>
        <div
          className="cropper-stage"
          style={{ width: BOX, height: BOX }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerLeave={up}
        >
          <img
            src={src}
            alt=""
            draggable={false}
            style={{ position: 'absolute', left, top, width: drawW, height: drawH, maxWidth: 'none' }}
          />
          <div className="cropper-mask" />
        </div>
        <input
          className="cropper-zoom"
          type="range"
          min={1}
          max={3}
          step={0.01}
          value={zoom}
          onChange={(e) => setZoom(parseFloat(e.target.value))}
        />
        <div className="modal-actions">
          <button type="button" className="link" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
          <button type="button" className="primary" onClick={save} disabled={busy || !nat}>
            {busy ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function Chat({ token, user, onLogout, onUserUpdate }: Props) {
  const [servers, setServers] = useState<Server[]>([])
  const [activeServerId, setActiveServerId] = useState<string | null>(null)
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null)

  const allChannelsMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string; serverId: string }>()
    servers.forEach((s) => {
      s.channels?.forEach((c) => {
        map.set(c.id, { id: c.id, name: c.name, serverId: s.id })
      })
    })
    return map
  }, [servers])

  const handleChannelClick = (channelId: string, serverId: string) => {
    setView('server')
    setActiveServerId(serverId)
    setActiveChannelId(channelId)
  }
  const [messages, setMessages] = useState<Message[]>([])
  const [onlineUsers, setOnlineUsers] = useState<User[]>([])
  const [text, setText] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false) // мобильное боковое меню (каналы)
  const [membersOpen, setMembersOpen] = useState(false) // мобильная панель участников (выезжает справа)
  const [collapsedCats, setCollapsedCats] = useState<{ text: boolean; voice: boolean }>({ text: false, voice: false })
  const [bannerClosed, setBannerClosed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('bannerClosed') || '{}')
    } catch {
      return {}
    }
  })
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const composerRef = useRef<HTMLInputElement>(null)
  const dmComposerRef = useRef<HTMLInputElement>(null)
  const [settingsChannel, setSettingsChannel] = useState<Channel | null>(null)

  // Вложение, готовое к отправке + статус загрузки
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Голос + выбранные устройства звука (запоминаем в localStorage)
  const [voiceState, setVoiceState] = useState<VoiceState>({})
  const [voiceChannelId, setVoiceChannelId] = useState<string | null>(null)
  const [micId, setMicId] = useState<string>(() => localStorage.getItem('micId') || '')
  const [spkId, setSpkId] = useState<string>(() => localStorage.getItem('spkId') || '')
  // Обработка микрофона (шумодав/эходав/автоусиление) — храним в localStorage, по умолчанию всё вкл.
  const [audioProcessing, setAudioProcessing] = useState<AudioProcessing>(() => {
    try {
      const s = JSON.parse(localStorage.getItem('audioProcessing') || '{}')
      return {
        echoCancellation: s.echoCancellation ?? true,
        noiseSuppression: s.noiseSuppression ?? true,
        autoGainControl: s.autoGainControl ?? true
      }
    } catch {
      return { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }
  })
  function toggleAudioProc(key: keyof AudioProcessing) {
    setAudioProcessing((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      localStorage.setItem('audioProcessing', JSON.stringify(next))
      return next
    })
  }
  const { muted, toggleMute, micError, audioContainerRef, speaking, cameraOn, toggleCamera, screenOn, toggleScreen, deafened, toggleDeafen, videos, participants, ping, quality, volumes, setUserVolume } =
    useVoice(voiceChannelId, token, micId || undefined, spkId || undefined, audioProcessing)
  // Чей ползунок громкости сейчас раскрыт (username), null — все свёрнуты
  const [openVolume, setOpenVolume] = useState<string | null>(null)
  // Запоминаем громкость до «заглушения», чтобы вернуть её при включении
  const preMuteVolRef = useRef<Record<string, number>>({})
  // Заглушить/включить участника лично для себя (мьют = громкость 0)
  function toggleMutePeer(username: string) {
    const cur = volumes[username] ?? 1
    if (cur > 0) {
      preMuteVolRef.current[username] = cur
      setUserVolume(username, 0)
    } else {
      setUserVolume(username, preMuteVolRef.current[username] || 1)
    }
  }
  // Видео-дорожки звонка: своя камера/экран и собеседника. Главный экран — приоритет демонстрации.
  const localCamTrack = videos.find((v) => v.isLocal && v.source === 'camera')
  const remoteCamTrack = videos.find((v) => !v.isLocal && v.source === 'camera')
  const remoteScreenTrack = videos.find((v) => !v.isLocal && v.source === 'screen')
  const localScreenTrack = videos.find((v) => v.isLocal && v.source === 'screen')
  const callMainVideo = remoteScreenTrack ?? remoteCamTrack ?? localScreenTrack ?? null
  // Групповой звонок — больше двух участников в комнате (1-на-1 = ровно 2)
  const isGroupCall = participants.length > 2

  // Звонки 1-на-1 (голос): callPeer — с кем звонок; статус; входящий звонок; короткая заметка
  const [callPeer, setCallPeer] = useState<Friend | null>(null)
  const [callStatus, setCallStatus] = useState<'outgoing' | 'active' | null>(null)
  const [incomingCall, setIncomingCall] = useState<{ from: NamedUser; room: string } | null>(null)
  const [callNote, setCallNote] = useState('')
  // Окно звонка: на ком крупный фокус. false — собеседник/демонстрация (по умолчанию), true — ты сам.
  // Переключается кликом по мини-плитке. Сбрасывается, когда звонок завершён.
  const [focusSelf, setFocusSelf] = useState(false)
  useEffect(() => {
    if (!callPeer) setFocusSelf(false)
  }, [callPeer])
  // Правая панель в окне звонка: на десктопе открыта, на телефоне закрыта (чтобы не теснить кнопки)
  const [callChatOpen, setCallChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 768 : true))
  const [qualityOpen, setQualityOpen] = useState(true) // секция «Качество звука» в окне звонка
  const [callSeconds, setCallSeconds] = useState(0) // длительность активного разговора

  // «Печатает…»: scope ('channel:<id>' | 'dm:<userId>') -> { userId: имя }
  const [typing, setTyping] = useState<Record<string, Record<string, string>>>({})
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const typingSentRef = useRef(0)

  // Модальные окна
  const [modal, setModal] = useState<ModalType | null>(null)
  const [modalValue, setModalValue] = useState('')
  const [modalError, setModalError] = useState('')
  const [channelType, setChannelType] = useState<'text' | 'voice'>('text')
  const [channelCategory, setChannelCategory] = useState<string | null>(null)
  const [isChannelPrivate, setIsChannelPrivate] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]) // список для панели «Пользователи»
  const [pwCurrent, setPwCurrent] = useState('') // смена пароля
  const [pwNew, setPwNew] = useState('')
  const [pwOk, setPwOk] = useState(false)

  // Домашний экран: друзья + личные сообщения
  const [view, setView] = useState<'home' | 'server'>('home') // новички стартуют на «Друзья»
  const [friends, setFriends] = useState<Friend[]>([])
  const [incoming, setIncoming] = useState<FriendRequest[]>([])
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([])
  const [addFriendName, setAddFriendName] = useState('')
  const [addFriendMsg, setAddFriendMsg] = useState('')
  const [friendsTab, setFriendsTab] = useState<'all' | 'online' | 'requests'>('all') // фильтр на «Друзья»
  const addFriendInputRef = useRef<HTMLInputElement>(null)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [dmSearch, setDmSearch] = useState('') // поиск по диалогам в колонке лички
  const [activeDmUserId, setActiveDmUserId] = useState<string | null>(null)
  const [dmMessages, setDmMessages] = useState<DMMessage[]>([])
  const [dmText, setDmText] = useState('')

  // Правая инфо-панель диалога (профиль / общие серверы / закреп / медиа) + видимость участников сервера
  const [infoOpen, setInfoOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 1100 : true))
  const [showMembers, setShowMembers] = useState(true)
  // Личные заметки о собеседниках (хранятся локально на устройстве)
  const [notes, setNotes] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('peerNotes') || '{}')
    } catch {
      return {}
    }
  })
  function saveNote(userId: string, value: string) {
    setNotes((prev) => {
      const next = { ...prev, [userId]: value }
      localStorage.setItem('peerNotes', JSON.stringify(next))
      return next
    })
  }

  // Персональные ники для друзей (на сервере, видны только мне). Меняем оптимистично —
  // имя обновляется везде сразу, а запись на сервер шлём с задержкой (дебаунс).
  const [nicknames, setNicknames] = useState<Record<string, string>>({})
  const nickSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  function changeNickname(userId: string, value: string) {
    const v = value.slice(0, 32)
    setNicknames((prev) => {
      const next = { ...prev }
      if (v.trim()) next[userId] = v
      else delete next[userId]
      return next
    })
    clearTimeout(nickSaveTimers.current[userId])
    nickSaveTimers.current[userId] = setTimeout(() => {
      api.setNickname(userId, v.trim(), token).catch(() => {})
    }, 500)
  }

  // Поиск по сообщениям открытого чата
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search)
    }, 300)
    return () => clearTimeout(handler)
  }, [search])
  // Отключённые уведомления (mute) по чатам: ключи 'c:'+channelId / 'd:'+userId
  const [mutedChats, setMutedChats] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('mutedChats') || '[]')
    } catch {
      return []
    }
  })
  const isChatMuted = (key: string) => mutedChats.includes(key)
  function toggleChatMute(key: string) {
    setMutedChats((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      localStorage.setItem('mutedChats', JSON.stringify(next))
      return next
    })
  }

  // Аватарка: выбор картинки → кроппер → upload → /auth/avatar
  const [avatarSrc, setAvatarSrc] = useState<string | null>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  function pickAvatarFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) setAvatarSrc(URL.createObjectURL(file))
  }
  function closeCropper() {
    if (avatarSrc) URL.revokeObjectURL(avatarSrc)
    setAvatarSrc(null)
  }
  async function saveAvatarBlob(blob: Blob) {
    setAvatarBusy(true)
    setSettingsMsg('')
    try {
      const up = await api.uploadFile(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }), token)
      const d = await api.setAvatar(up.url, token)
      onUserUpdate(d.user)
      closeCropper()
      setSettingsMsg('Аватарка обновлена ✓')
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Не удалось сохранить аватарку')
    } finally {
      setAvatarBusy(false)
    }
  }
  async function removeAvatar() {
    setAvatarBusy(true)
    setSettingsMsg('')
    try {
      const d = await api.setAvatar(null, token)
      onUserUpdate(d.user)
      setSettingsMsg('Аватарка убрана')
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Не удалось убрать аватарку')
    } finally {
      setAvatarBusy(false)
    }
  }

  // Настройки: устройства звука + смена ника
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([])
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([])
  const [nickInput, setNickInput] = useState('')
  const [settingsMsg, setSettingsMsg] = useState('')

  // Непрочитанное (счётчики по каналам/личке), хранится на сервере (ReadState)
  const [unreadChannels, setUnreadChannels] = useState<Record<string, number>>({})
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({})

  const bottomRef = useRef<HTMLDivElement>(null)
  const dmBottomRef = useRef<HTMLDivElement>(null)
  // Что сейчас открыто — чтобы сокет-слушатели (созданы один раз) понимали, считать ли непрочитанным
  const focusRef = useRef<{ view: 'home' | 'server'; channelId: string | null; dmId: string | null }>({
    view: 'home',
    channelId: null,
    dmId: null
  })

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null
  const activeChannel = activeServer?.channels.find((c) => c.id === activeChannelId) ?? null
  const voiceChannelName = servers.flatMap((s) => s.channels).find((c) => c.id === voiceChannelId)?.name ?? ''
  const isOwner = !!activeServer && activeServer.ownerId === user.id
  const isAdmin = !!user.isAdmin
  const canManage = isOwner || isAdmin // владелец сервера или глобальный админ
  const textChannels = activeServer?.channels.filter((c) => c.type !== 'voice') ?? []
  const voiceChannels = activeServer?.channels.filter((c) => c.type === 'voice') ?? []
  // Значок роли участника: ADMIN (себе, если глобальный админ) или «владелец» (владельцу сервера)
  function memberBadge(id: string) {
    if (id === user.id && isAdmin) return <span className="member-badge admin">admin</span>
    if (activeServer && id === activeServer.ownerId) return <span className="member-badge owner">владелец</span>
    return null
  }
  function closeBanner(serverId: string) {
    setBannerClosed((p) => {
      const n = { ...p, [serverId]: true }
      localStorage.setItem('bannerClosed', JSON.stringify(n))
      return n
    })
  }

  // Имя собеседника с учётом моего персонального ника (если задан) → displayName → логин.
  // Принимает и обычных юзеров (id), и участников голоса (userId).
  const nameOf = (u: { id?: string; userId?: string; username: string; displayName?: string | null }): string => {
    const id = u.id ?? u.userId
    return (id ? nicknames[id] : undefined) || displayOf(u)
  }

  const onlineIds = new Set(onlineUsers.map((u) => u.id))
  // Участники активного сервера, разбитые на «в сети» / «не в сети» (по глобальному presence).
  // Так в панели справа видны только члены ЭТОГО сервера, а не все онлайн подряд.
  const byName = (a: NamedUser, b: NamedUser) => nameOf(a).localeCompare(nameOf(b), 'ru')
  const serverMembers = activeServer?.members ?? []
  const allMembersMap = new Map<string, NamedUser>()
  for (const s of servers) for (const m of s.members) allMembersMap.set(m.id, m)
  const onlineMembers = serverMembers.filter((m) => onlineIds.has(m.id)).sort(byName)
  const offlineMembers = serverMembers.filter((m) => !onlineIds.has(m.id)).sort(byName)
  // Друзья с учётом вкладки (Все / только в сети) и поиск по диалогам лички
  const shownFriends = friendsTab === 'online' ? friends.filter((f) => onlineIds.has(f.id)) : friends
  const dmQuery = dmSearch.trim().toLowerCase()
  const shownConversations = dmQuery
    ? conversations.filter((c) => nameOf(c.user).toLowerCase().includes(dmQuery))
    : conversations
  const activeDmUser = activeDmUserId
    ? friends.find((f) => f.id === activeDmUserId) ??
      conversations.find((c) => c.user.id === activeDmUserId)?.user ??
      null
    : null
  const activeDmIsFriend = !!activeDmUserId && friends.some((f) => f.id === activeDmUserId)
  // Общие серверы с собеседником — из своих серверов, где он состоит в участниках
  const mutualServers = activeDmUser ? servers.filter((s) => s.members.some((m) => m.id === activeDmUser!.id)) : []
  // Ссылки из переписки — для блока «Медиа, ссылки и файлы» (последние сверху)
  const dmLinks = activeDmUser
    ? dmMessages
        .flatMap((m) => (m.content.match(/https?:\/\/[^\s]+/g) || []).map((url) => ({ url, id: m.id })))
        .reverse()
        .slice(0, 12)
    : []
  // Файлы из переписки — для блока «Медиа, ссылки и файлы»
  const dmFiles = activeDmUser ? dmMessages.filter((m) => m.attachmentUrl).slice(-12).reverse() : []
  // Поиск: фильтрация сообщений открытого чата
  const searchQuery = search.trim().toLowerCase()
  const searching = searchQuery.length > 0
  const shownMessages = messages
  const shownDms = searching
    ? dmMessages.filter((m) => (m.content || '').toLowerCase().includes(searchQuery))
    : dmMessages

  // 1) Сокет: онлайн + голос + личка/друзья; грузим серверы и данные «Друзья»
  useEffect(() => {
    const socket = connectSocket(token)
    socket.on('presence', (list: User[]) => setOnlineUsers(list))
    socket.on('voice_state', (state: VoiceState) => setVoiceState(state))

    // Личка: новое сообщение — в открытый диалог, иначе считаем непрочитанным
    socket.on('dm_message', (m: DMMessage) => {
      const otherId = m.senderId === user.id ? m.recipientId : m.senderId
      if (!otherId) return
      const f = focusRef.current
      const isOpen = f.view === 'home' && f.dmId === otherId
      if (isOpen) {
        setDmMessages((prev) => [...prev, m])
        if (m.senderId !== user.id) api.markRead('dm', otherId, token).catch(() => {})
      } else if (m.senderId !== user.id) {
        setUnreadDms((prev) => ({ ...prev, [otherId]: (prev[otherId] || 0) + 1 }))
      }
      // Сразу поднимаем/добавляем диалог в список (без полной перезагрузки /dm).
      // Собеседник: для входящего — отправитель, для исходящего (эхо) — получатель.
      const other = m.senderId === user.id ? m.recipient : m.sender
      if (other) {
        setConversations((prev) => [
          { user: other, lastContent: m.content || (m.attachmentUrl ? '📎 Вложение' : ''), lastAt: m.createdAt },
          ...prev.filter((c) => c.user.id !== other.id)
        ])
      }
    })
    // Активность в каналах сервера — для индикатора непрочитанного в неоткрытых каналах
    socket.on('channel_activity', (a: { channelId: string; authorId: string }) => {
      if (a.authorId === user.id) return
      const f = focusRef.current
      if (f.view === 'server' && f.channelId === a.channelId) return // открыт — читаем
      setUnreadChannels((prev) => ({ ...prev, [a.channelId]: (prev[a.channelId] || 0) + 1 }))
    })
    // Упоминание (@) в канале — помечаем как непрочитанное (если канал не открыт)
    socket.on('mention', (data: { channelId: string; serverId: string; authorName: string }) => {
      const f = focusRef.current
      if (f.view === 'server' && f.channelId === data.channelId) return
      setUnreadChannels((prev) => ({ ...prev, [data.channelId]: (prev[data.channelId] || 0) + 1 }))
    })
    // Друзья: заявки/изменения — перезагружаем списки
    socket.on('friend_request', () => {
      loadFriends()
      loadRequests()
    })
    socket.on('friend_update', () => {
      loadFriends()
      loadRequests()
      loadConversations()
    })

    // --- Звонки ---
    socket.on('call_ringing', ({ room }: { room: string }) => setVoiceChannelId(room)) // зашли в комнату, ждём ответа
    socket.on('call_accepted', () => setCallStatus('active'))
    socket.on('call_declined', () => {
      endCallLocal()
      setCallNote('Звонок отклонён')
    })
    socket.on('call_unavailable', () => {
      endCallLocal()
      setCallNote('Пользователь не в сети')
    })
    socket.on('incoming_call', (payload: { from: NamedUser; room: string }) => setIncomingCall(payload))
    socket.on('call_canceled', () => setIncomingCall(null))
    socket.on('call_ended', () => endCallLocal())

    // «Печатает…»
    socket.on('typing', ({ channelId, userId, name }: { channelId: string; userId: string; name: string }) =>
      addTyping('channel:' + channelId, userId, name)
    )
    socket.on('dm_typing', ({ fromUserId, name }: { fromUserId: string; name: string }) =>
      addTyping('dm:' + fromUserId, fromUserId, name)
    )

    api.getServers(token).then((data) => {
      const list: Server[] = data.servers
      setServers(list)
      const firstServer = list[0]
      if (firstServer) {
        setActiveServerId(firstServer.id)
        const firstText = firstServer.channels.find((c) => c.type !== 'voice') ?? firstServer.channels[0]
        setActiveChannelId(firstText?.id ?? null)
      }
    })
    loadFriends()
    loadRequests()
    loadConversations()
    loadNicknames()
    // Push-уведомления (только нативная Android-сборка): регистрируем токен устройства;
    // по тапу на уведомление о сообщении открываем нужный диалог (звонок придёт сам через сокет).
    initPush(token)
    onPushTap((data) => {
      if (data.type === 'dm' && typeof data.fromUserId === 'string') openDm(data.fromUserId)
    })
    api
      .getUnread(token)
      .then((d) => {
        setUnreadChannels(d.channels || {})
        setUnreadDms(d.dms || {})
      })
      .catch(() => {})
    return () => disconnectSocket()
  }, [token])

  // Выход из аккаунта: сначала снимаем push-токен с этого устройства, потом выходим
  function handleLogout() {
    stopPush(token).finally(() => onLogout())
  }

  // Что открыто сейчас — для сокет-слушателей (чтобы не считать открытый чат непрочитанным)
  useEffect(() => {
    focusRef.current = { view, channelId: activeChannelId, dmId: activeDmUserId }
  }, [view, activeChannelId, activeDmUserId])

  // При смене канала/диалога — сбрасываем поиск
  useEffect(() => {
    setSearchOpen(false)
    setSearch('')
  }, [activeChannelId, activeDmUserId])

  // Короткая заметка о звонке («отклонён»/«не в сети») гаснет сама
  useEffect(() => {
    if (!callNote) return
    const t = setTimeout(() => setCallNote(''), 4000)
    return () => clearTimeout(t)
  }, [callNote])

  // Таймер длительности разговора (идёт, пока звонок активен)
  useEffect(() => {
    if (callStatus !== 'active') {
      setCallSeconds(0)
      return
    }
    const t = setInterval(() => setCallSeconds((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [callStatus])

  // История лички + отметка «прочитано» при выборе диалога
  useEffect(() => {
    if (!activeDmUserId) {
      setDmMessages([])
      return
    }
    const dmId = activeDmUserId
    api
      .getDmMessages(dmId, token)
      .then((d) => setDmMessages(d.messages))
      .catch(() => setDmMessages([]))
    api.markRead('dm', dmId, token).catch(() => {})
    setUnreadDms((prev) => {
      if (!prev[dmId]) return prev
      const next = { ...prev }
      delete next[dmId]
      return next
    })
  }, [activeDmUserId, token])

  // Автопрокрутка лички вниз
  useEffect(() => {
    dmBottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [dmMessages])

  // Загрузка сообщений канала (с поддержкой поиска)
  useEffect(() => {
    if (!activeChannelId) {
      setMessages([])
      return
    }
    api
      .getMessages(activeChannelId, token, debouncedSearch || undefined)
      .then((data) => setMessages(data.messages))
      .catch(() => setMessages([]))
  }, [activeChannelId, debouncedSearch, token])

  // 2) Текстовый канал: комната + подписка на новые сообщения
  useEffect(() => {
    if (!activeChannelId) return
    const socket = getSocket()
    if (!socket) return

    socket.emit('join_channel', activeChannelId)

    function onNew(msg: Message) {
      if (msg.channelId !== activeChannelId) return
      setMessages((prev) => [...prev, msg])
      const f = focusRef.current
      if (f.view === 'server' && f.channelId === activeChannelId && msg.author.id !== user.id) {
        api.markRead('channel', activeChannelId, token).catch(() => {})
      }
    }
    function onDeleted(payload: { id: string; channelId: string }) {
      if (payload.channelId === activeChannelId) setMessages((prev) => prev.filter((m) => m.id !== payload.id))
    }
    socket.on('new_message', onNew)
    socket.on('message_deleted', onDeleted)
    return () => {
      socket.off('new_message', onNew)
      socket.off('message_deleted', onDeleted)
    }
  }, [activeChannelId, token])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Отмечаем открытый канал прочитанным (на сервере) и убираем его значок непрочитанного
  useEffect(() => {
    if (view !== 'server' || !activeChannelId) return
    const cid = activeChannelId
    api.markRead('channel', cid, token).catch(() => {})
    setUnreadChannels((prev) => {
      if (!prev[cid]) return prev
      const next = { ...prev }
      delete next[cid]
      return next
    })
  }, [view, activeChannelId, token])

  async function refreshServers(): Promise<Server[]> {
    const data = await api.getServers(token)
    setServers(data.servers)
    return data.servers
  }

  function selectServer(server: Server) {
    setView('server')
    setActiveServerId(server.id)
    const firstText = server.channels.find((c) => c.type !== 'voice') ?? server.channels[0]
    setActiveChannelId(firstText?.id ?? null)
  }

  // --- Друзья и личка ---
  async function loadFriends() {
    try {
      const d = await api.listFriends(token)
      setFriends(d.friends)
    } catch {
      /* игнор */
    }
  }
  async function loadRequests() {
    try {
      const d = await api.listFriendRequests(token)
      setIncoming(d.incoming)
      setOutgoing(d.outgoing)
    } catch {
      /* игнор */
    }
  }
  async function loadConversations() {
    try {
      const d = await api.listConversations(token)
      setConversations(d.conversations)
    } catch {
      /* игнор */
    }
  }
  async function loadNicknames() {
    try {
      const d = await api.getNicknames(token)
      setNicknames(d.nicknames || {})
    } catch {
      /* игнор */
    }
  }

  function openHome() {
    setView('home')
    setActiveDmUserId(null)
    setSidebarOpen(false)
  }
  function openDm(id: string) {
    setView('home')
    setActiveDmUserId(id)
    setSidebarOpen(false)
  }

  async function addFriend(e: FormEvent) {
    e.preventDefault()
    const name = addFriendName.trim()
    if (!name) return
    setAddFriendMsg('')
    try {
      const res = await api.sendFriendRequest(name, token)
      setAddFriendName('')
      setAddFriendMsg(res.status === 'accepted' ? `Теперь вы друзья с ${name} ✓` : `Заявка отправлена: ${name} ✓`)
      loadFriends()
      loadRequests()
    } catch (err) {
      setAddFriendMsg(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function acceptRequest(id: string) {
    try {
      await api.acceptFriendRequest(id, token)
      loadFriends()
      loadRequests()
    } catch {
      /* игнор */
    }
  }
  async function declineRequest(id: string) {
    try {
      await api.declineFriendRequest(id, token)
      loadRequests()
    } catch {
      /* игнор */
    }
  }
  async function removeFriendFn(id: string) {
    if (!window.confirm('Удалить из друзей?')) return
    try {
      await api.removeFriend(id, token)
      loadFriends()
      loadConversations()
    } catch {
      /* игнор */
    }
  }
  function sendDm(e: FormEvent) {
    e.preventDefault()
    const content = dmText.trim()
    if ((!content && !pendingFile) || !activeDmUserId) return
    getSocket()?.emit('dm_send', { recipientId: activeDmUserId, content, attachment: pendingFile ?? undefined })
    // Сразу показываем диалог в списке слева (даже если это первое сообщение)
    if (activeDmUser) {
      const peer = activeDmUser
      setConversations((prev) => [
        {
          user: peer,
          lastContent: content || (pendingFile ? '📎 ' + pendingFile.name : ''),
          lastAt: new Date().toISOString()
        },
        ...prev.filter((c) => c.user.id !== peer.id)
      ])
    }
    setDmText('')
    setPendingFile(null)
    setUploadError('')
    setEmojiOpen(false)
  }

  // «Печатает…»: добавить/обновить запись + автоудаление через 4с
  function addTyping(scope: string, userId: string, name: string) {
    if (userId === user.id) return
    setTyping((prev) => ({ ...prev, [scope]: { ...(prev[scope] || {}), [userId]: name } }))
    const key = scope + '|' + userId
    clearTimeout(typingTimers.current[key])
    typingTimers.current[key] = setTimeout(() => {
      setTyping((prev) => {
        const s = { ...(prev[scope] || {}) }
        delete s[userId]
        return { ...prev, [scope]: s }
      })
    }, 4000)
  }
  // Сообщить «я печатаю» (не чаще раза в 2.5с)
  function notifyTyping(kind: 'channel' | 'dm') {
    const now = Date.now()
    if (now - typingSentRef.current < 2500) return
    typingSentRef.current = now
    const s = getSocket()
    if (kind === 'channel' && activeChannelId) s?.emit('typing', { channelId: activeChannelId })
    else if (kind === 'dm' && activeDmUserId) s?.emit('dm_typing', { toUserId: activeDmUserId })
  }
  // Текст индикатора «печатает» для области (канал/диалог)
  function typingText(scope: string): string {
    const names = Object.values(typing[scope] || {})
    if (names.length === 0) return ''
    if (names.length === 1) return `${names[0]} печатает…`
    if (names.length === 2) return `${names[0]} и ${names[1]} печатают…`
    return 'Несколько человек печатают…'
  }

  // Голос: просто меняем состояние — всю работу (микрофон, WebRTC, join/leave) делает useVoice
  function joinVoice(channelId: string) {
    getSocket()?.emit('voice_join', channelId) // presence-значки «кто в голосе»
    setVoiceChannelId(channelId)
  }
  function leaveVoice() {
    getSocket()?.emit('voice_leave')
    setVoiceChannelId(null)
  }

  // --- Звонки друзьям (голос) ---
  function endCallLocal() {
    setVoiceChannelId(null)
    setCallPeer(null)
    setCallStatus(null)
  }
  function startCall(peer: Friend) {
    if (voiceChannelId) leaveVoice() // выйти из голосового канала/звонка, если был
    getSocket()?.emit('call_invite', { toUserId: peer.id })
    setCallPeer(peer)
    setCallStatus('outgoing')
    setCallNote('')
    setView('home')
    setActiveDmUserId(peer.id) // открыть диалог — там покажется большое окно звонка
  }
  function acceptCall() {
    if (!incomingCall) return
    const { from, room } = incomingCall
    setVoiceChannelId(room)
    setCallPeer(from)
    setCallStatus('active')
    getSocket()?.emit('call_accept', { toUserId: from.id })
    setIncomingCall(null)
    setView('home')
    setActiveDmUserId(from.id) // открыть диалог со звонящим
  }
  function declineCall() {
    if (!incomingCall) return
    getSocket()?.emit('call_decline', { toUserId: incomingCall.from.id })
    setIncomingCall(null)
  }
  function hangUp() {
    // В групповом звонке (>2 участников) «положить трубку» = выйти самому: остальные
    // остаются, их клиенты увидят выход через LiveKit. В 1-на-1 — завершаем для обоих.
    if (callPeer) {
      if (callStatus === 'outgoing') getSocket()?.emit('call_cancel', { toUserId: callPeer.id })
      else if (participants.length <= 2) getSocket()?.emit('call_end', { toUserId: callPeer.id })
    }
    endCallLocal()
  }
  // Добавить друга в текущий звонок (групповой) — зовём его в ТУ ЖЕ комнату.
  // Любой участник может добавлять своих друзей; приглашённый всё равно подтверждает.
  function inviteToCall(friend: Friend) {
    if (!voiceChannelId) return
    getSocket()?.emit('call_invite', { toUserId: friend.id, room: voiceChannelId })
    closeModal()
  }

  async function deleteServer() {
    if (!activeServerId) return
    try {
      await api.deleteServer(activeServerId, token)
      const list = await refreshServers()
      const first = list[0] ?? null
      if (first) {
        setActiveServerId(first.id)
        setActiveChannelId(first.channels.find((c) => c.type !== 'voice')?.id ?? first.channels[0]?.id ?? null)
      } else {
        setActiveServerId(null)
        setActiveChannelId(null)
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось удалить сервер')
    }
  }

  function openServerRename() {
    if (!activeServer) return
    setModalValue(activeServer.name)
    setModalError('')
    setModal('renameServer')
  }
  function openChannelSettings(c: Channel) {
    setSettingsChannel(c)
    setModalValue(c.name)
    setModalError('')
    setModal('channelSettings')
  }

  async function renameServer() {
    if (!activeServerId) return
    const name = modalValue.trim()
    if (!name) return
    try {
      await api.renameServer(activeServerId, name, token)
      await refreshServers()
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function renameChannel() {
    if (!settingsChannel) return
    const name = modalValue.trim()
    if (!name) return
    try {
      await api.renameChannel(settingsChannel.id, name, token)
      await refreshServers()
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function clearChannel() {
    if (!settingsChannel) return
    try {
      await api.clearChannelMessages(settingsChannel.id, token)
      if (settingsChannel.id === activeChannelId) setMessages([])
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function deleteChannel() {
    if (!settingsChannel) return
    const delId = settingsChannel.id
    try {
      await api.deleteChannel(delId, token)
      const list = await refreshServers()
      if (delId === activeChannelId) {
        const srv = list.find((s) => s.id === activeServerId)
        const next = srv?.channels.find((c) => c.type !== 'voice') ?? srv?.channels[0]
        setActiveChannelId(next?.id ?? null)
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }

  function closeModal() {
    setModal(null)
    setModalValue('')
    setModalError('')
    setInviteCode('')
    setCopied(false)
    setSettingsChannel(null)
    setPwCurrent('')
    setPwNew('')
    setPwOk(false)
    setSettingsMsg('')
  }

  async function openModal(type: ModalType) {
    setModalValue('')
    setModalError('')
    setInviteCode('')
    setCopied(false)
    setChannelType('text')
    setPwCurrent('')
    setPwNew('')
    setPwOk(false)
    setModal(type)
    if (type === 'invite' && activeServerId) {
      try {
        const res = await api.createInvite(activeServerId, token)
        setInviteCode(res.code)
      } catch (err) {
        setModalError(err instanceof Error ? err.message : 'Не удалось создать приглашение')
      }
    } else if (type === 'adminUsers') {
      try {
        const res = await api.adminListUsers(token)
        setAdminUsers(res.users)
      } catch (err) {
        setModalError(err instanceof Error ? err.message : 'Не удалось загрузить пользователей')
      }
    } else if (type === 'settings') {
      setNickInput(user.displayName || '')
      setSettingsMsg('')
      loadAudioDevices()
    }
  }

  async function submitModal(e: FormEvent) {
    e.preventDefault()
    const value = modalValue.trim()
    if (!value) return
    setModalError('')
    try {
      if (modal === 'server') {
        const { server } = await api.createServer(value, token)
        await refreshServers()
        setActiveServerId(server.id)
        setActiveChannelId(server.channels[0]?.id ?? null)
      } else if (modal === 'channel' && activeServerId) {
        await api.createChannel(activeServerId, value, token, channelType, channelCategory, isChannelPrivate)
        await refreshServers()
      } else if (modal === 'category' && activeServerId) {
        await api.createCategory(activeServerId, value, token)
        await refreshServers()
      } else if (modal === 'join') {
        const { server } = await api.joinByCode(value, token)
        await refreshServers()
        if (server) {
          setActiveServerId(server.id)
          setActiveChannelId(server.channels[0]?.id ?? null)
        }
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не получилось')
    }
  }

  function copyInvite() {
    navigator.clipboard.writeText(inviteCode).then(() => setCopied(true))
  }

  // Заливаем файл на сервер (картинки предварительно ужимаем), метаданные кладём в pendingFile
  async function uploadAttachment(file: File) {
    setUploadError('')
    setUploading(true)
    try {
      const prepared = await downscaleImage(file)
      const res = await api.uploadFile(prepared, token)
      setPendingFile(res)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Не удалось загрузить файл')
    } finally {
      setUploading(false)
    }
  }
  function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // позволяем выбрать тот же файл снова
    if (file) uploadAttachment(file)
  }
  // Вставка картинки из буфера (Ctrl+V) — например скриншот
  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    const items = e.clipboardData?.items
    if (!items) return
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const file = it.getAsFile()
        if (file) {
          e.preventDefault()
          uploadAttachment(file)
        }
        return
      }
    }
  }
  function cancelAttachment() {
    setPendingFile(null)
    setUploadError('')
  }

  // Удалить сообщение (своё — сразу; чужое, как админ — с подтверждением). Удаление
  // прилетит всем в канале через событие message_deleted.
  function deleteMessage(m: Message) {
    const mine = m.author.id === user.id
    if (!mine && !window.confirm('Удалить это сообщение?')) return
    getSocket()?.emit('delete_message', { messageId: m.id })
  }

  // Удалить пользователя (только админ). Сносит его серверы и сообщения.
  async function deleteUser(id: string, username: string) {
    if (!window.confirm(`Удалить пользователя «${username}» со всеми его серверами и сообщениями? Это необратимо.`)) return
    setModalError('')
    try {
      await api.adminDeleteUser(id, token)
      setAdminUsers((prev) => prev.filter((u) => u.id !== id))
      await refreshServers() // вдруг удалили владельца видимого сервера
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось удалить пользователя')
    }
  }

  // Сменить свой пароль (нужен текущий для подтверждения)
  async function changePassword() {
    if (pwNew.length < 6) {
      setModalError('Новый пароль — минимум 6 символов')
      return
    }
    setModalError('')
    try {
      await api.changePassword(pwCurrent, pwNew, token)
      setPwOk(true)
      setPwCurrent('')
      setPwNew('')
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось сменить пароль')
    }
  }

  // --- Настройки ---
  async function loadAudioDevices() {
    try {
      // Кратко берём микрофон, чтобы получить названия устройств (без доступа они пустые)
      await navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((s) => s.getTracks().forEach((t) => t.stop()))
        .catch(() => {})
      const devices = await navigator.mediaDevices.enumerateDevices()
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput'))
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'))
    } catch {
      /* устройства недоступны — оставим пусто */
    }
  }
  function pickMic(id: string) {
    setMicId(id)
    if (id) localStorage.setItem('micId', id)
    else localStorage.removeItem('micId')
  }
  function pickSpk(id: string) {
    setSpkId(id)
    if (id) localStorage.setItem('spkId', id)
    else localStorage.removeItem('spkId')
  }
  async function saveDisplayName() {
    setSettingsMsg('')
    try {
      const d = await api.changeDisplayName(nickInput.trim(), token)
      onUserUpdate(d.user)
      setSettingsMsg('Ник сохранён ✓')
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Не удалось сохранить ник')
    }
  }

  // Упоминания (@): определяем, есть ли незавершённый @-запрос перед курсором
  function detectMention(value: string, cursorPos: number) {
    const before = value.slice(0, cursorPos)
    const match = before.match(/@([^\s<@]*)$/)
    if (match) {
      setMentionQuery(match[1].toLowerCase())
      setMentionIdx(0)
    } else {
      setMentionQuery(null)
    }
  }
  // Фильтрованный список для автокомплита (до 8 совпадений)
  const mentionCandidates = mentionQuery !== null
    ? serverMembers
        .filter((m) => {
          const q = mentionQuery
          return (
            m.username.toLowerCase().includes(q) ||
            (m.displayName || '').toLowerCase().includes(q)
          )
        })
        .slice(0, 8)
    : []
  function insertMention(member: NamedUser, inputRef: RefObject<HTMLInputElement | null>, setter: (v: string) => void, currentText: string) {
    const el = inputRef.current
    const cursorPos = el?.selectionStart ?? currentText.length
    const before = currentText.slice(0, cursorPos)
    const match = before.match(/@([^\s<@]*)$/)
    if (!match) return
    const start = cursorPos - match[0].length
    const token = `@${member.username} `
    const newText = currentText.slice(0, start) + token + currentText.slice(cursorPos)
    setter(newText)
    setMentionQuery(null)
    setTimeout(() => {
      const pos = start + token.length
      el?.setSelectionRange(pos, pos)
      el?.focus()
    }, 0)
  }
  function handleMentionKey(e: ReactKeyboardEvent<HTMLInputElement>, inputRef: RefObject<HTMLInputElement | null>, setter: (v: string) => void, currentText: string) {
    if (mentionQuery === null || mentionCandidates.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setMentionIdx((i) => Math.min(i + 1, mentionCandidates.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setMentionIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      insertMention(mentionCandidates[mentionIdx], inputRef, setter, currentText)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setMentionQuery(null)
    }
  }

  function send(e: FormEvent) {
    e.preventDefault()
    const content = text.trim()
    if ((!content && !pendingFile) || !activeChannelId) return
    
    // Преобразуем @username в <@userId> перед отправкой на бэкенд
    const resolvedContent = replaceMentionsWithIds(content, serverMembers)
    
    getSocket()?.emit('send_message', {
      channelId: activeChannelId,
      content: resolvedContent,
      attachment: pendingFile ?? undefined
    })
    setText('')
    setPendingFile(null)
    setUploadError('')
    setEmojiOpen(false)
    setMentionQuery(null)
  }

  const modalTitle =
    modal === 'server' ? 'Новый сервер' : modal === 'channel' ? 'Новый канал' : modal === 'category' ? 'Новая категория' : modal === 'join' ? 'Войти по коду' : ''

  return (
    <div
      className={
        'chat' +
        (sidebarOpen ? ' sidebar-open' : '') +
        (membersOpen && view === 'server' ? ' members-open' : '')
      }
    >
      {/* Затемнение позади выезжающих панелей (только на телефоне) */}
      <div
        className="mobile-overlay"
        onClick={() => {
          setSidebarOpen(false)
          setMembersOpen(false)
        }}
      />

      {/* Колонка серверов */}
      <aside className="servers-rail">
        <button
          className={'server-icon home' + (view === 'home' ? ' active' : '')}
          title="Друзья и личные сообщения"
          onClick={openHome}
        >
          <IconHome />
          {Object.keys(unreadDms).length > 0 && <span className="rail-unread" />}
        </button>
        <div className="rail-divider" />
        {servers.map((s) => {
          const unread = s.channels.some((c) => !isChatMuted('c:' + c.id) && unreadChannels[c.id])
          return (
            <button
              key={s.id}
              className={'server-icon' + (view === 'server' && s.id === activeServerId ? ' active' : '')}
              title={s.name}
              onClick={() => selectServer(s)}
            >
              {initial(s.name)}
              {unread && <span className="rail-unread" />}
            </button>
          )
        })}
        <button className="server-icon add" title="Создать или войти в сервер" onClick={() => openModal('server')}>
          +
        </button>
        {/* Скачать Android-приложение — только в вебе (внутри самого приложения не нужно) */}
        {!Capacitor.isNativePlatform() && (
          <a
            className="server-icon download"
            href={fileUrl('/download/tarnveil.apk')}
            title="Скачать приложение для Android"
            download
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
              <path d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1Z" />
              <path d="M5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z" />
            </svg>
          </a>
        )}
      </aside>

      {/* Колонка каналов */}
      <nav className="channels">
        {view === 'server' ? (
          <>
        <div className="server-name">
          <span className="server-name-text">{activeServer?.name ?? 'TarnVeil'}</span>
          {activeServer && (
            <div className="server-actions">
              <button className="icon-btn" title="Пригласить" onClick={() => openModal('invite')}>
                🔗
              </button>
              <button className="icon-btn" title="Создать категорию" onClick={() => openModal('category')}>
                📁
              </button>
              <button className="icon-btn" title="Создать канал" onClick={() => openModal('channel')}>
                +
              </button>
              {canManage && (
                <>
                  <button className="icon-btn" title="Переименовать сервер" onClick={openServerRename}>
                    ✎
                  </button>
                  <button className="icon-btn danger" title="Удалить сервер" onClick={() => openModal('deleteServer')}>
                    🗑
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="channel-list">
          {(() => {
            const categories = activeServer?.categories ?? []
            const uncategorizedText = textChannels.filter(c => !c.categoryId)
            const uncategorizedVoice = voiceChannels.filter(c => !c.categoryId)

            const renderTextChannel = (c: any) => {
              const gear = canManage ? (
                <button className="channel-gear" title="Настройки канала" onClick={() => openChannelSettings(c)}>
                  ⚙
                </button>
              ) : null
              const unread = isChatMuted('c:' + c.id) ? 0 : unreadChannels[c.id]
              return (
                <div key={c.id} className="channel-row">
                  <button
                    className={'channel' + (c.id === activeChannelId ? ' active' : '') + (unread ? ' unread' : '')}
                    onClick={() => {
                      setActiveChannelId(c.id)
                      setSidebarOpen(false)
                    }}
                  >
                    <span className="hash">{c.isPrivate ? '🔒' : '#'}</span>
                    {c.name}
                    {unread ? <span className="unread-badge">{unread}</span> : null}
                  </button>
                  {gear}
                </div>
              )
            }

            const renderVoiceChannel = (c: any) => {
              const gear = canManage ? (
                <button className="channel-gear" title="Настройки канала" onClick={() => openChannelSettings(c)}>
                  ⚙
                </button>
              ) : null
              const members = voiceState[c.id] ?? []
              const here = c.id === voiceChannelId
              return (
                <div key={c.id} className="voice-group">
                  <div className="channel-row">
                    <button
                      className={'channel voice' + (here ? ' active' : '')}
                      onClick={() => {
                        here ? leaveVoice() : joinVoice(c.id)
                        setSidebarOpen(false)
                      }}
                    >
                      <span className="vicon">{c.isPrivate ? '🔒' : '🔊'}</span>
                      {c.name}
                    </button>
                    {gear}
                  </div>
                  {members.map((m: any) => {
                    const isSelf = m.userId === user.id
                    const canVol = here && !isSelf // громкость можно крутить только тем, кого реально слышим
                    const vol = Math.round((volumes[m.username] ?? 1) * 100)
                    return (
                      <div className="voice-member-wrap" key={m.socketId}>
                        <div className={'voice-member' + (speaking.has(m.username) ? ' speaking' : '')}>
                          <span className="vdot" />
                          <span className="vm-name">
                            {nameOf(m)}
                            {isSelf ? ' (ты)' : ''}
                          </span>
                          {canVol && (
                            <button
                              className={'vm-vol-btn' + (openVolume === m.username ? ' on' : '')}
                              title="Громкость"
                              onClick={() => setOpenVolume(openVolume === m.username ? null : m.username)}
                            >
                              {vol === 0 ? '🔇' : '🔊'}
                            </button>
                          )}
                        </div>
                        {canVol && openVolume === m.username && (
                          <div className="vm-vol">
                            <button
                              className={'vm-mute' + (vol === 0 ? ' on' : '')}
                              onClick={() => toggleMutePeer(m.username)}
                            >
                              {vol === 0 ? 'Включить звук' : 'Заглушить'}
                            </button>
                            <div className="vm-vol-row">
                              <input
                                type="range"
                                min={0}
                                max={200}
                                value={vol}
                                onChange={(e) => setUserVolume(m.username, Number(e.target.value) / 100)}
                              />
                              <span className="vm-vol-val">{vol}%</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            }

            return (
              <>
                <div className="channel-category">
                  <button
                    className="channel-category-label"
                    onClick={() => setCollapsedCats((s) => ({ ...s, text: !s.text }))}
                  >
                    <span className={'cat-chevron' + (collapsedCats.text ? ' collapsed' : '')}>⌄</span>
                    Без категории
                  </button>
                  {canManage && (
                    <button className="channel-category-add" title="Создать канал" onClick={() => { setChannelCategory(null); openModal('channel') }}>
                      +
                    </button>
                  )}
                </div>
                {!collapsedCats.text && (
                  <>
                    {uncategorizedText.map(renderTextChannel)}
                    {uncategorizedVoice.map(renderVoiceChannel)}
                  </>
                )}
                
                {categories.map((cat: any) => {
                  const catText = textChannels.filter(c => c.categoryId === cat.id)
                  const catVoice = voiceChannels.filter(c => c.categoryId === cat.id)
                  const isCollapsed = collapsedCats[cat.id]
                  return (
                    <div key={cat.id}>
                      <div className="channel-category">
                        <button
                          className="channel-category-label"
                          onClick={() => setCollapsedCats((s) => ({ ...s, [cat.id]: !s[cat.id] }))}
                        >
                          <span className={'cat-chevron' + (isCollapsed ? ' collapsed' : '')}>⌄</span>
                          {cat.name.toUpperCase()}
                        </button>
                        {canManage && (
                          <button className="channel-category-add" title="Создать канал" onClick={() => { setChannelCategory(cat.id); openModal('channel') }}>
                            +
                          </button>
                        )}
                      </div>
                      {!isCollapsed && (
                        <>
                          {catText.map(renderTextChannel)}
                          {catVoice.map(renderVoiceChannel)}
                        </>
                      )}
                    </div>
                  )
                })}
              </>
            )
          })()}
        </div>

        {/* Карточка приглашения внизу сайдбара */}
        {activeServer && (
          <button className="side-invite" onClick={() => openModal('invite')}>
            <span className="side-invite-icon">
              <IconPersonAdd />
            </span>
            <span className="side-invite-text">
              <span className="side-invite-title">Пригласите друзей</span>
              <span className="side-invite-sub">Больше друзей — больше веселья!</span>
            </span>
            <span className="side-invite-arrow">›</span>
          </button>
        )}
          </>
        ) : (
          <>
            <div className="server-name">
              <span className="server-name-text">Личные сообщения</span>
            </div>
            <div className="channel-list">
              <div className="dm-search">
                <svg className="dm-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                  <path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5Zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14Z" />
                </svg>
                <input
                  value={dmSearch}
                  onChange={(e) => setDmSearch(e.target.value)}
                  placeholder="Поиск сообщений"
                />
              </div>
              <button
                className={'dm-home-btn' + (activeDmUserId === null ? ' active' : '')}
                onClick={() => {
                  setActiveDmUserId(null)
                  setSidebarOpen(false)
                }}
              >
                👋 Друзья
              </button>
              <div className="dm-section">Личные сообщения</div>
              {conversations.length === 0 && <div className="dm-empty">Здесь появятся чаты</div>}
              {dmQuery && shownConversations.length === 0 && conversations.length > 0 && (
                <div className="dm-empty">Ничего не найдено</div>
              )}
              {shownConversations.map((c) => {
                const unread = unreadDms[c.user.id]
                return (
                  <button
                    key={c.user.id}
                    className={'dm-item' + (activeDmUserId === c.user.id ? ' active' : '') + (unread ? ' unread' : '')}
                    onClick={() => openDm(c.user.id)}
                  >
                    <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} className="avatar small">
                      <span className={onlineIds.has(c.user.id) ? 'online-dot' : 'offline-dot'} />
                    </Avatar>
                    <span className="dm-item-name">{nameOf(c.user)}</span>
                    {unread ? <span className="unread-badge">{unread}</span> : null}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {/* Панель голосового статуса */}
        {voiceChannelId && !callPeer && (
          <div className="voice-bar">
            <div className="voice-bar-info">
              <span className={'voice-bar-status' + (micError ? ' err' : '')}>
                <span className="vb-signal" aria-hidden="true" />
                {micError ? 'Нет микрофона' : 'Голос подключён'}
              </span>
              <span className="voice-bar-channel">{voiceChannelName}</span>
            </div>
            <div className="voice-bar-actions">
              {!micError && (
                <button
                  className={'vb-ic' + (muted ? ' off' : '')}
                  onClick={toggleMute}
                  title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                >
                  {muted ? <IconMicOff /> : <IconMic />}
                </button>
              )}
              <button
                className={'vb-ic' + (deafened ? ' off' : '')}
                onClick={toggleDeafen}
                title={deafened ? 'Включить звук' : 'Заглушить звук'}
              >
                {deafened ? <IconDeafen /> : <IconHeadphones />}
              </button>
              <button className="vb-ic leave" onClick={leaveVoice} title="Отключиться от голоса">
                <IconLeave />
              </button>
            </div>
          </div>
        )}

        {/* Плашка звонка в сайдбаре — только когда большое окно звонка НЕ открыто */}
        {callPeer && !(view === 'home' && activeDmUserId === callPeer.id) && (
          <div className={'voice-bar call-bar' + (speaking.has(callPeer.username) ? ' speaking' : '')}>
            <div className="voice-bar-info">
              <span className={'voice-bar-status' + (micError ? ' err' : '')}>
                <span className={'vb-signal' + (callStatus === 'outgoing' ? ' ring' : '')} aria-hidden="true" />
                {micError ? 'Нет микрофона' : callStatus === 'outgoing' ? 'Звоним…' : 'В разговоре'}
              </span>
              <span className="voice-bar-channel">{nameOf(callPeer)}</span>
            </div>
            <div className="voice-bar-actions">
              {!micError && callStatus === 'active' && (
                <button
                  className={'vb-ic' + (muted ? ' off' : '')}
                  onClick={toggleMute}
                  title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                >
                  {muted ? <IconMicOff /> : <IconMic />}
                </button>
              )}
              <button className="vb-ic leave hangup" onClick={hangUp} title="Положить трубку">
                <IconPhone />
              </button>
            </div>
          </div>
        )}

        <div className="user-bar">
          <Avatar name={displayOf(user)} url={user.avatarUrl} className="avatar small">
            <span className="online-dot" />
          </Avatar>
          <div className="user-bar-meta">
            <span className="me">{displayOf(user)}</span>
            <span className="user-bar-sub">в сети</span>
          </div>
          {isAdmin && (
            <span className="admin-badge" title="Глобальный администратор">
              admin
            </span>
          )}
          <button className="user-bar-gear" onClick={() => openModal('settings')} title="Настройки">
            <IconSettings />
          </button>
        </div>
      </nav>

      {/* Основная область — сообщения */}
      <main className="main">
        {view === 'server' ? (
          <>
        <header className="channel-header">
          <button
            className="menu-btn"
            onClick={() => {
              setSidebarOpen(true)
              setMembersOpen(false)
            }}
            title="Каналы"
          >
            ☰
          </button>
          <span className="ch-title">
            <span className="hash">#</span>
            {activeChannel?.name ?? '—'}
          </span>
          <div className="header-icons">
            <button
              className={'head-ic' + (searchOpen ? ' on' : '')}
              onClick={() => setSearchOpen((o) => !o)}
              title="Поиск"
            >
              <IconSearch />
            </button>
            <button className="head-ic" title="Закреплённые сообщения">
              <IconPin />
            </button>
            <button
              className={'head-ic' + (showMembers ? ' on' : '')}
              onClick={() => {
                if (window.innerWidth <= 768) setMembersOpen(true)
                else setShowMembers((v) => !v)
                setSidebarOpen(false)
              }}
              title="Участники"
            >
              <IconPeople />
            </button>
            <button
              className={'head-ic' + (activeChannelId && isChatMuted('c:' + activeChannelId) ? ' off' : '')}
              onClick={() => activeChannelId && toggleChatMute('c:' + activeChannelId)}
              title={
                activeChannelId && isChatMuted('c:' + activeChannelId)
                  ? 'Включить уведомления канала'
                  : 'Отключить уведомления канала'
              }
            >
              {activeChannelId && isChatMuted('c:' + activeChannelId) ? <IconBellOff /> : <IconBell />}
            </button>
            {canManage && activeChannel && (
              <button
                className="head-ic"
                onClick={() => openChannelSettings(activeChannel)}
                title="Настройки канала"
              >
                <IconSettings />
              </button>
            )}
            {activeServer && (
              <button className="header-invite" onClick={() => openModal('invite')} title="Пригласить">
                <IconPersonAdd />
                <span>Пригласить</span>
              </button>
            )}
          </div>
        </header>

        {searchOpen && (
          <div className="chat-search">
            <span className="chat-search-ic">
              <IconSearch />
            </span>
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по сообщениям канала"
            />
            {searching && <span className="chat-search-count">{shownMessages.length} найдено</span>}
            <button
              type="button"
              className="chat-search-close"
              onClick={() => {
                setSearchOpen(false)
                setSearch('')
              }}
              title="Закрыть поиск"
            >
              ✕
            </button>
          </div>
        )}

        <div className="messages">
          {activeServer && !bannerClosed[activeServer.id] && (
            <div className="welcome-banner">
              <button className="welcome-close" onClick={() => closeBanner(activeServer.id)} title="Скрыть">
                ✕
              </button>
              <div className="welcome-head">
                <MascotWave />
                <div className="welcome-headtext">
                  <div className="welcome-title">Добро пожаловать на сервер {activeServer.name}! 👋</div>
                  <div className="welcome-sub">Начните общение, пригласите друзей и создайте уютное сообщество.</div>
                </div>
              </div>
              <div className="welcome-actions">
                <button className="welcome-card" onClick={() => openModal('invite')}>
                  <span className="welcome-card-icon purple">
                    <IconPersonAdd />
                  </span>
                  <span className="welcome-card-text">
                    <span className="welcome-card-title">Пригласить друзей</span>
                    <span className="welcome-card-sub">Позовите друзей на сервер</span>
                  </span>
                  <span className="welcome-card-arrow">›</span>
                </button>
                <button className="welcome-card" onClick={() => openModal('channel')}>
                  <span className="welcome-card-icon blue">#</span>
                  <span className="welcome-card-text">
                    <span className="welcome-card-title">Создать канал</span>
                  </span>
                  <span className="welcome-card-arrow">›</span>
                </button>
                <button className="welcome-card" onClick={() => openModal('category')}>
                  <span className="welcome-card-icon green">📁</span>
                  <span className="welcome-card-text">
                    <span className="welcome-card-title">Создать категорию</span>
                    <span className="welcome-card-sub">Организуйте общение по темам</span>
                  </span>
                  <span className="welcome-card-arrow">›</span>
                </button>
                {canManage && (
                  <button className="welcome-card" onClick={openServerRename}>
                    <span className="welcome-card-icon green">
                      <IconSettings />
                    </span>
                    <span className="welcome-card-text">
                      <span className="welcome-card-title">Настройки сервера</span>
                      <span className="welcome-card-sub">Имя и управление</span>
                    </span>
                    <span className="welcome-card-arrow">›</span>
                  </button>
                )}
              </div>
            </div>
          )}
          {!searching && messages.length === 0 && (
            <div className="empty">Здесь пока пусто. Напиши первое сообщение! ✍️</div>
          )}
          {searching && messages.length === 0 && (
            <div className="empty">Ничего не найдено 🔍</div>
          )}
          {shownMessages.map((m, i) => {
            const prev = shownMessages[i - 1]
            const sameDay = prev && new Date(prev.createdAt).toDateString() === new Date(m.createdAt).toDateString()
            const showDate = !searching && (!prev || !sameDay)
            const grouped =
              !searching &&
              !!prev &&
              prev.author.id === m.author.id &&
              !!sameDay &&
              new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000

            return (
              <Fragment key={m.id}>
                {showDate && (
                  <div className="date-divider">
                    <span>{formatDate(m.createdAt)}</span>
                  </div>
                )}
                <div className={'message' + (grouped ? ' grouped' : '')}>
                  {grouped ? (
                    <div className="message-gutter">
                      <span className="hover-time">{formatTime(m.createdAt)}</span>
                    </div>
                  ) : (
                    <Avatar name={nameOf(m.author)} url={m.author.avatarUrl} className="avatar" />
                  )}
                  <div className="message-body">
                    {!grouped && (
                      <div className="message-head">
                        <span className="author">{nameOf(m.author)}</span>
                        <span className="time">{formatTime(m.createdAt)}</span>
                      </div>
                    )}
                    {m.content && <div className="content">{linkify(m.content, allMembersMap, allChannelsMap, handleChannelClick)}</div>}
                    {m.attachmentUrl &&
                      (m.attachmentType?.startsWith('image/') ? (
                        <a
                          className="attachment-image-link"
                          href={fileUrl(m.attachmentUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <img
                            className="attachment-image"
                            src={fileUrl(m.attachmentUrl)}
                            alt={m.attachmentName ?? ''}
                            loading="lazy"
                            decoding="async"
                          />
                        </a>
                      ) : (
                        <a className="attachment-file" href={fileUrl(m.attachmentUrl)} download={m.attachmentName ?? true}>
                          <span className="af-icon">📄</span>
                          <span className="af-meta">
                            <span className="af-name">{m.attachmentName ?? 'файл'}</span>
                            <span className="af-size">{formatSize(m.attachmentSize ?? 0)}</span>
                          </span>
                          <span className="af-download">⬇</span>
                        </a>
                      ))}
                  </div>
                  {(isAdmin || m.author.id === user.id) && (
                    <button className="message-delete" title="Удалить сообщение" onClick={() => deleteMessage(m)}>
                      🗑
                    </button>
                  )}
                </div>
              </Fragment>
            )
          })}
          <div ref={bottomRef} />
        </div>

        {typingText('channel:' + activeChannelId) && (
          <div className="typing-indicator">{typingText('channel:' + activeChannelId)}</div>
        )}
        <form className="composer" onSubmit={send}>
          {emojiOpen && (
            <div className="emoji-popup">
              {EMOJIS.map((e) => (
                <button type="button" key={e} className="emoji" onClick={() => setText((t) => t + e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
          {mentionQuery !== null && mentionCandidates.length > 0 && (
            <div className="mention-popup">
              {mentionCandidates.map((m, idx) => (
                <button
                  type="button"
                  key={m.id}
                  className={'mention-item' + (idx === mentionIdx ? ' active' : '')}
                  onMouseEnter={() => setMentionIdx(idx)}
                  onClick={() => insertMention(m, composerRef, setText, text)}
                >
                  <Avatar name={displayOf(m)} url={m.avatarUrl} className="avatar tiny" />
                  <span className="mention-item-name">{displayOf(m)}</span>
                  <span className="mention-item-username">{m.username}</span>
                </button>
              ))}
            </div>
          )}
          {(pendingFile || uploading || uploadError) && (
            <div className="attachment-preview">
              {uploading ? (
                <span className="ap-info">Загрузка файла…</span>
              ) : uploadError ? (
                <span className="ap-error">⚠️ {uploadError}</span>
              ) : pendingFile ? (
                <>
                  {pendingFile.type.startsWith('image/') ? (
                    <img className="ap-thumb" src={fileUrl(pendingFile.url)} alt="" />
                  ) : (
                    <span className="ap-icon">📄</span>
                  )}
                  <span className="ap-name">{pendingFile.name}</span>
                  <span className="ap-size">{formatSize(pendingFile.size)}</span>
                </>
              ) : null}
              {!uploading && (
                <button type="button" className="ap-remove" onClick={cancelAttachment} title="Убрать">
                  ✕
                </button>
              )}
            </div>
          )}
          <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={handleFilePick} />
          <div className="composer-field">
            <button
              type="button"
              className="comp-ic plus"
              onClick={() => fileInputRef.current?.click()}
              disabled={!activeChannel || uploading}
              title="Прикрепить файл"
            >
              <IconPlusCircle />
            </button>
            <input
              ref={composerRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length)
                notifyTyping('channel')
              }}
              onKeyDown={(e) => handleMentionKey(e, composerRef, setText, text)}
              onPaste={handlePaste}
              placeholder={activeChannel ? `Написать в #${activeChannel.name}` : 'Выбери канал'}
              disabled={!activeChannel}
            />
            <button
              type="button"
              className="comp-ic emoji-toggle"
              onClick={() => setEmojiOpen((o) => !o)}
              disabled={!activeChannel}
              title="Эмодзи"
            >
              <IconSmiley />
            </button>
          </div>
          <button
            type="submit"
            className="send-btn"
            disabled={!activeChannel || uploading || (!text.trim() && !pendingFile)}
            title="Отправить"
          >
            ➤
          </button>
        </form>
          </>
        ) : activeDmUser ? (
          <>
            {!(callPeer && callPeer.id === activeDmUser.id) && (
              <header className="channel-header">
                <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Чаты">
                  ☰
                </button>
                <Avatar
                  name={nameOf(activeDmUser)}
                  url={activeDmUser.avatarUrl}
                  className="avatar small dm-head-avatar"
                >
                  <span className={onlineIds.has(activeDmUser.id) ? 'online-dot' : 'offline-dot'} />
                </Avatar>
                <div className="dm-head-meta">
                  <span className="dm-head-name">{nameOf(activeDmUser)}</span>
                  <span className={'dm-head-status' + (onlineIds.has(activeDmUser.id) ? '' : ' offline')}>
                    {onlineIds.has(activeDmUser.id) ? 'в сети' : formatLastSeen(activeDmUser.lastSeenAt)}
                  </span>
                </div>
                <div className="header-icons">
                  <button
                    className={'head-ic' + (searchOpen ? ' on' : '')}
                    onClick={() => setSearchOpen((o) => !o)}
                    title="Поиск"
                  >
                    <IconSearch />
                  </button>
                  <button className="head-ic" title="Закреплённые сообщения">
                    <IconPin />
                  </button>
                  {activeDmIsFriend && (
                    <button className="head-ic" onClick={() => startCall(activeDmUser)} title="Позвонить">
                      <IconPhone />
                    </button>
                  )}
                  <button
                    className={'head-ic' + (infoOpen ? ' on' : '')}
                    onClick={() => setInfoOpen((v) => !v)}
                    title="Профиль и сведения"
                  >
                    <IconPeople />
                  </button>
                  <button className="head-ic" title="Ещё">
                    <IconDots />
                  </button>
                </div>
              </header>
            )}
            {callPeer && callPeer.id === activeDmUser.id ? (
              <div className="call-screen">
                {/* Шапка звонка */}
                <header className="call-top">
                  <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Меню">
                    ☰
                  </button>
                  <span className="call-top-icon">
                    <IconPhone />
                  </span>
                  <div className="call-top-info">
                    <div className="call-top-title">Звонок с {nameOf(activeDmUser)}</div>
                    <div className="call-top-sub">
                      {micError
                        ? '⚠️ нет доступа к микрофону'
                        : callStatus === 'active'
                        ? `${formatDuration(callSeconds)}${ping != null ? ` · ${ping} мс` : ''}`
                        : 'Соединение…'}
                    </div>
                  </div>
                </header>

                <div className="call-body">
                  {/* Сцена: собеседник + своё мини-окно */}
                  <div className="call-stage">
                    {focusSelf ? (
                      localCamTrack ? (
                        <div className="call-video-main">
                          <CallVideo track={localCamTrack.track} mirror />
                          <span className="call-video-label">Твоя камера</span>
                        </div>
                      ) : (
                        <>
                          <div className={'call-viz' + (speaking.has(user.username) ? ' speaking' : '')}>
                            <Avatar name={displayOf(user)} url={user.avatarUrl} className="call-avatar-xl" />
                          </div>
                          <div className="call-stage-name">{displayOf(user)} (ты)</div>
                          <div className="call-stage-status">{muted ? 'Микрофон выключен' : 'В разговоре'}</div>
                        </>
                      )
                    ) : callMainVideo ? (
                      <div className="call-video-main">
                        <CallVideo track={callMainVideo.track} />
                        <span className="call-video-label">
                          {callMainVideo.isLocal
                            ? 'Твой экран'
                            : nameOf(activeDmUser) + (callMainVideo.source === 'screen' ? ' — экран' : '')}
                        </span>
                      </div>
                    ) : isGroupCall ? (
                      <div className="call-grid">
                        {participants
                          .filter((p) => !p.isLocal)
                          .map((p) => (
                            <div
                              className={'call-grid-tile' + (speaking.has(p.username) ? ' speaking' : '')}
                              key={p.identity}
                            >
                              <Avatar name={p.name} url={p.avatarUrl} className="call-grid-avatar" />
                              <span className="call-grid-name">{p.name}</span>
                              {p.micMuted && (
                                <span className="call-grid-mute" title="Микрофон выключен">
                                  <IconMicOff />
                                </span>
                              )}
                            </div>
                          ))}
                      </div>
                    ) : (
                      <>
                        <div className={'call-viz' + (speaking.has(activeDmUser.username) ? ' speaking' : '')}>
                          <Avatar
                            name={nameOf(activeDmUser)}
                            url={activeDmUser.avatarUrl}
                            className="call-avatar-xl"
                          />
                        </div>
                        <div className="call-stage-name">{nameOf(activeDmUser)}</div>
                        <div className="call-stage-status">{callStatus === 'active' ? 'В разговоре' : 'Звоним…'}</div>
                        <div className={'call-speaking' + (speaking.has(activeDmUser.username) ? ' on' : '')}>
                          <span className="eq">
                            <i />
                            <i />
                            <i />
                            <i />
                          </span>
                          Говорит
                        </div>
                      </>
                    )}

                    {/* Мини-плитка: показывает того, кто НЕ на главной сцене. Клик — поменять фокус. */}
                    <button
                      type="button"
                      className="call-self"
                      onClick={() => setFocusSelf((v) => !v)}
                      title={focusSelf ? 'Развернуть собеседника' : 'Развернуть себя'}
                    >
                      {focusSelf ? (
                        <>
                          {remoteCamTrack ? (
                            <CallVideo track={remoteCamTrack.track} className="call-self-video" />
                          ) : (
                            <Avatar
                              name={nameOf(activeDmUser)}
                              url={activeDmUser.avatarUrl}
                              className={'call-self-avatar' + (speaking.has(activeDmUser.username) ? ' speaking' : '')}
                            />
                          )}
                          <span className="call-self-name">{nameOf(activeDmUser)}</span>
                        </>
                      ) : (
                        <>
                          {localCamTrack ? (
                            <CallVideo track={localCamTrack.track} mirror className="call-self-video" />
                          ) : (
                            <Avatar
                              name={displayOf(user)}
                              url={user.avatarUrl}
                              className={'call-self-avatar' + (speaking.has(user.username) ? ' speaking' : '')}
                            />
                          )}
                          <span className="call-self-name">{displayOf(user)} (ты)</span>
                          {muted && (
                            <span className="call-self-mute" title="Микрофон выключен">
                              <IconMicOff />
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  </div>

                  {/* Правая панель: участники + чат звонка */}
                  <aside className={'call-side' + (callChatOpen ? ' open' : '')}>
                    <div className="call-side-head">Участники — {Math.max(participants.length, 1)}</div>
                    {participants.map((p) => {
                      const isSelf = p.isLocal
                      const micOff = isSelf ? muted : p.micMuted
                      const vol = Math.round((volumes[p.username] ?? 1) * 100)
                      return (
                        <div className="call-part-wrap" key={p.identity}>
                          <div className="call-part">
                            <Avatar name={p.name} url={p.avatarUrl} className="avatar small">
                              <span className="online-dot" />
                            </Avatar>
                            <div className="member-meta">
                              <span className="member-name">
                                {p.name}
                                {isSelf ? ' (ты)' : ''}
                              </span>
                              <span className="member-status online">В разговоре</span>
                            </div>
                            <span className={'call-mic' + (micOff ? ' off' : '')}>
                              {micOff ? (
                                <IconMicOff />
                              ) : speaking.has(p.username) ? (
                                <span className="eq">
                                  <i />
                                  <i />
                                  <i />
                                  <i />
                                </span>
                              ) : (
                                <IconMic />
                              )}
                            </span>
                          </div>
                          {!isSelf && (
                            <div className="call-vol">
                              <button
                                className="call-vol-mute"
                                title={vol === 0 ? 'Включить звук' : 'Заглушить'}
                                onClick={() => toggleMutePeer(p.username)}
                              >
                                {vol === 0 ? '🔇' : '🔊'}
                              </button>
                              <input
                                type="range"
                                min={0}
                                max={200}
                                value={vol}
                                onChange={(e) => setUserVolume(p.username, Number(e.target.value) / 100)}
                              />
                              <span className="call-vol-val">{vol}%</span>
                            </div>
                          )}
                        </div>
                      )
                    })}

                    <div className="call-side-head call-chat-head">Чат звонка</div>
                    <div className="call-chat-msgs">
                      {dmMessages.length === 0 && <div className="call-chat-empty">Сообщений пока нет</div>}
                      {dmMessages.map((m) => (
                        <div className={'call-msg' + (m.senderId === user.id ? ' me' : '')} key={m.id}>
                          <div className="call-msg-head">
                            <span className="call-msg-name">{nameOf(m.sender)}</span>
                            <span className="call-msg-time">{formatTime(m.createdAt)}</span>
                          </div>
                          <div className="call-msg-text">{linkify(m.content, allMembersMap, allChannelsMap, handleChannelClick)}</div>
                        </div>
                      ))}
                      <div ref={dmBottomRef} />
                    </div>
                    <form className="call-chat-form" onSubmit={sendDm}>
                      <input
                        value={dmText}
                        onChange={(e) => {
                          setDmText(e.target.value)
                          notifyTyping('dm')
                        }}
                        placeholder="Написать сообщение…"
                      />
                      <button type="submit" className="call-chat-send" disabled={!dmText.trim()} title="Отправить">
                        ➤
                      </button>
                    </form>

                    <button className="call-side-head call-quality-head" onClick={() => setQualityOpen((o) => !o)}>
                      <span>Качество звука</span>
                      <span className={'cat-chevron' + (qualityOpen ? '' : ' collapsed')}>⌄</span>
                    </button>
                    {qualityOpen && (
                      <div className={'call-quality-card q-' + qualityLabel(quality).cls}>
                        <span className="cqc-bars">
                          <i />
                          <i />
                          <i />
                        </span>
                        <div className="cqc-meta">
                          <span className="cqc-title">
                            {callStatus === 'active' ? qualityLabel(quality).text : 'Соединение…'}
                          </span>
                          <span className="cqc-sub">
                            {qualityLabel(quality).sub}
                            {ping != null ? ` · ${ping} мс` : ''}
                          </span>
                        </div>
                      </div>
                    )}
                  </aside>
                </div>

                {/* Нижняя панель управления */}
                <div className="call-dock">
                  <button
                    className={'call-dock-btn' + (muted ? ' off' : '')}
                    onClick={toggleMute}
                    disabled={micError}
                    title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                  >
                    <span className="call-dock-ic">{muted ? <IconMicOff /> : <IconMic />}</span>
                    <span className="call-dock-lbl">Микрофон</span>
                  </button>
                  <button
                    className={'call-dock-btn' + (deafened ? ' off' : '')}
                    onClick={toggleDeafen}
                    title={deafened ? 'Включить звук и микрофон' : 'Заглушить звук и микрофон'}
                  >
                    <span className="call-dock-ic">{deafened ? <IconDeafen /> : <IconHeadphones />}</span>
                    <span className="call-dock-lbl">Звук</span>
                  </button>
                  <button
                    className={'call-dock-btn' + (cameraOn ? ' active' : '')}
                    onClick={toggleCamera}
                    title={cameraOn ? 'Выключить камеру' : 'Включить камеру'}
                  >
                    <span className="call-dock-ic">
                      <IconVideo />
                    </span>
                    <span className="call-dock-lbl">Видео</span>
                  </button>
                  <button
                    className={'call-dock-btn' + (screenOn ? ' active' : '')}
                    onClick={toggleScreen}
                    title={screenOn ? 'Остановить показ' : 'Показать экран'}
                  >
                    <span className="call-dock-ic">
                      <IconScreenShare />
                    </span>
                    <span className="call-dock-lbl">Демонстрация</span>
                  </button>
                  <button
                    className={'call-dock-btn' + (callChatOpen ? ' active' : '')}
                    onClick={() => setCallChatOpen((o) => !o)}
                    title="Чат звонка"
                  >
                    <span className="call-dock-ic">
                      <IconChat />
                    </span>
                    <span className="call-dock-lbl">Чат</span>
                  </button>
                  <button className="call-dock-btn" onClick={() => openModal('addToCall')} title="Добавить в звонок">
                    <span className="call-dock-ic">
                      <IconPersonAdd />
                    </span>
                    <span className="call-dock-lbl">Добавить</span>
                  </button>
                  <button className="call-dock-btn" onClick={() => openModal('settings')} title="Настройки">
                    <span className="call-dock-ic">
                      <IconSettings />
                    </span>
                    <span className="call-dock-lbl">Настройки</span>
                  </button>
                  <button className="call-dock-btn hangup" onClick={hangUp} title="Завершить звонок">
                    <span className="call-dock-ic">
                      <IconPhone />
                    </span>
                    <span className="call-dock-lbl">Завершить</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
            {searchOpen && (
              <div className="chat-search">
                <span className="chat-search-ic">
                  <IconSearch />
                </span>
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Поиск по переписке"
                />
                {searching && <span className="chat-search-count">{shownDms.length} найдено</span>}
                <button
                  type="button"
                  className="chat-search-close"
                  onClick={() => {
                    setSearchOpen(false)
                    setSearch('')
                  }}
                  title="Закрыть поиск"
                >
                  ✕
                </button>
              </div>
            )}
            <div className="messages">
              {dmMessages.length === 0 && <div className="empty">Начни переписку с {nameOf(activeDmUser)} 👋</div>}
              {searching && shownDms.length === 0 && dmMessages.length > 0 && (
                <div className="empty">Ничего не найдено</div>
              )}
              {shownDms.map((m, i) => {
                const prev = shownDms[i - 1]
                const sameDay =
                  prev && new Date(prev.createdAt).toDateString() === new Date(m.createdAt).toDateString()
                const showDate = !searching && (!prev || !sameDay)
                const grouped =
                  !searching &&
                  !!prev &&
                  prev.senderId === m.senderId &&
                  !!sameDay &&
                  new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000
                return (
                  <Fragment key={m.id}>
                    {showDate && (
                      <div className="date-divider">
                        <span>{formatDate(m.createdAt)}</span>
                      </div>
                    )}
                    <div className={'message' + (grouped ? ' grouped' : '')}>
                      {grouped ? (
                        <div className="message-gutter">
                          <span className="hover-time">{formatTime(m.createdAt)}</span>
                        </div>
                      ) : (
                        <Avatar name={nameOf(m.sender)} url={m.sender.avatarUrl} className="avatar" />
                      )}
                      <div className="message-body">
                        {!grouped && (
                          <div className="message-head">
                            <span className="author">{nameOf(m.sender)}</span>
                            <span className="time">{formatTime(m.createdAt)}</span>
                          </div>
                        )}
                        {m.content && <div className="content">{linkify(m.content, allMembersMap, allChannelsMap, handleChannelClick)}</div>}
                        {m.attachmentUrl &&
                          (m.attachmentType?.startsWith('image/') ? (
                            <a
                              className="attachment-image-link"
                              href={fileUrl(m.attachmentUrl)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <img
                                className="attachment-image"
                                src={fileUrl(m.attachmentUrl)}
                                alt={m.attachmentName ?? ''}
                                loading="lazy"
                                decoding="async"
                              />
                            </a>
                          ) : (
                            <a
                              className="attachment-file"
                              href={fileUrl(m.attachmentUrl)}
                              download={m.attachmentName ?? true}
                            >
                              <span className="af-icon">📄</span>
                              <span className="af-meta">
                                <span className="af-name">{m.attachmentName ?? 'файл'}</span>
                                <span className="af-size">{formatSize(m.attachmentSize ?? 0)}</span>
                              </span>
                              <span className="af-download">⬇</span>
                            </a>
                          ))}
                      </div>
                    </div>
                  </Fragment>
                )
              })}
              <div ref={dmBottomRef} />
            </div>
            {typingText('dm:' + activeDmUserId) && (
              <div className="typing-indicator">{typingText('dm:' + activeDmUserId)}</div>
            )}
            <form className="composer" onSubmit={sendDm}>
              {emojiOpen && (
                <div className="emoji-popup">
                  {EMOJIS.map((e) => (
                    <button type="button" key={e} className="emoji" onClick={() => setDmText((t) => t + e)}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
              {(pendingFile || uploading || uploadError) && (
                <div className="attachment-preview">
                  {uploading ? (
                    <span className="ap-info">Загрузка файла…</span>
                  ) : uploadError ? (
                    <span className="ap-error">⚠️ {uploadError}</span>
                  ) : pendingFile ? (
                    <>
                      {pendingFile.type.startsWith('image/') ? (
                        <img className="ap-thumb" src={fileUrl(pendingFile.url)} alt="" />
                      ) : (
                        <span className="ap-icon">📄</span>
                      )}
                      <span className="ap-name">{pendingFile.name}</span>
                      <span className="ap-size">{formatSize(pendingFile.size)}</span>
                    </>
                  ) : null}
                  {!uploading && (
                    <button type="button" className="ap-remove" onClick={cancelAttachment} title="Убрать">
                      ✕
                    </button>
                  )}
                </div>
              )}
              <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={handleFilePick} />
              <div className="composer-field">
                <button
                  type="button"
                  className="comp-ic plus"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  title="Прикрепить файл"
                >
                  <IconPlusCircle />
                </button>
                <input
                  value={dmText}
                  onChange={(e) => {
                    setDmText(e.target.value)
                    notifyTyping('dm')
                  }}
                  onPaste={handlePaste}
                  placeholder={`Написать ${nameOf(activeDmUser)}`}
                  autoFocus
                />
                <button type="button" className="comp-ic emoji-toggle" onClick={() => setEmojiOpen((o) => !o)} title="Эмодзи">
                  <IconSmiley />
                </button>
              </div>
              <button
                type="submit"
                className="send-btn"
                disabled={uploading || (!dmText.trim() && !pendingFile)}
                title="Отправить"
              >
                ➤
              </button>
            </form>
              </>
            )}
          </>
        ) : (
          <div className="friends-panel">
            <header className="channel-header">
              <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Меню">
                ☰
              </button>
              <span className="friends-title">
                <IconPeople />
                Друзья
              </span>
            </header>
            <div className="friends-body">
              {/* Вкладки-фильтры */}
              <div className="friends-tabs">
                <button
                  className={'friends-tab' + (friendsTab === 'all' ? ' active' : '')}
                  onClick={() => setFriendsTab('all')}
                >
                  Все
                </button>
                <button
                  className={'friends-tab' + (friendsTab === 'online' ? ' active' : '')}
                  onClick={() => setFriendsTab('online')}
                >
                  Онлайн
                </button>
                <button
                  className={'friends-tab' + (friendsTab === 'requests' ? ' active' : '')}
                  onClick={() => setFriendsTab('requests')}
                >
                  Запросы
                  {incoming.length > 0 && <span className="tab-badge">{incoming.length}</span>}
                </button>
              </div>

              {/* Карточка «Добавить друга» */}
              <div className="add-friend-card">
                <div className="add-friend-icon">
                  <IconPersonAdd />
                </div>
                <div className="add-friend-main">
                  <div className="add-friend-heading">Добавить друга</div>
                  <div className="add-friend-sub">Введите логин пользователя, чтобы отправить запрос дружбы.</div>
                  <form className="add-friend" onSubmit={addFriend}>
                    <input
                      ref={addFriendInputRef}
                      value={addFriendName}
                      onChange={(e) => setAddFriendName(e.target.value)}
                      placeholder="Введите логин (например, Temchik125)"
                    />
                    <button type="submit" className="primary" disabled={!addFriendName.trim()}>
                      Добавить друга
                    </button>
                  </form>
                  {addFriendMsg && <div className="add-friend-msg">{addFriendMsg}</div>}
                </div>
              </div>

              {/* Содержимое выбранной вкладки */}
              {friendsTab === 'requests' ? (
                incoming.length === 0 && outgoing.length === 0 ? (
                  <FriendsEmpty onAdd={() => addFriendInputRef.current?.focus()} />
                ) : (
                  <>
                    {incoming.length > 0 && (
                      <div className="friends-section">
                        <div className="friends-section-title">Входящие заявки — {incoming.length}</div>
                        {incoming.map((r) => (
                          <div className="friend-row" key={r.id}>
                            <Avatar name={nameOf(r.user)} url={r.user.avatarUrl} className="avatar small" />
                            <div className="friend-meta">
                              <span className="friend-name">{nameOf(r.user)}</span>
                              <span className="friend-status">Хочет добавить вас в друзья</span>
                            </div>
                            <button className="primary small" onClick={() => acceptRequest(r.id)}>
                              Принять
                            </button>
                            <button className="ghost-btn" onClick={() => declineRequest(r.id)}>
                              Отклонить
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {outgoing.length > 0 && (
                      <div className="friends-section">
                        <div className="friends-section-title">Исходящие — {outgoing.length}</div>
                        {outgoing.map((r) => (
                          <div className="friend-row" key={r.id}>
                            <Avatar name={nameOf(r.user)} url={r.user.avatarUrl} className="avatar small" />
                            <div className="friend-meta">
                              <span className="friend-name">{nameOf(r.user)}</span>
                              <span className="friend-status">Заявка отправлена</span>
                            </div>
                            <span className="friend-pending">ожидает</span>
                            <button className="ghost-btn" onClick={() => declineRequest(r.id)}>
                              Отменить
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )
              ) : shownFriends.length === 0 ? (
                <FriendsEmpty onAdd={() => addFriendInputRef.current?.focus()} />
              ) : (
                <div className="friends-section">
                  <div className="friends-section-title">
                    {friendsTab === 'online' ? 'В сети' : 'Ваши друзья'} — {shownFriends.length}
                  </div>
                  {shownFriends.map((f) => {
                    const on = onlineIds.has(f.id)
                    return (
                      <div className="friend-row" key={f.id}>
                        <Avatar name={nameOf(f)} url={f.avatarUrl} className="avatar small">
                          <span className={on ? 'online-dot' : 'offline-dot'} />
                        </Avatar>
                        <div className="friend-meta">
                          <span className="friend-name">{nameOf(f)}</span>
                          <span className={'friend-status' + (on ? ' online' : '')}>
                            {on ? 'в сети' : formatLastSeen(f.lastSeenAt)}
                          </span>
                        </div>
                        <button className="friend-action write" onClick={() => openDm(f.id)} title="Написать">
                          <IconChat />
                          <span>Написать</span>
                        </button>
                        <button className="friend-action call" onClick={() => startCall(f)} title="Позвонить">
                          <IconPhone />
                        </button>
                        <button
                          className="friend-action danger"
                          onClick={() => removeFriendFn(f.id)}
                          title="Удалить из друзей"
                        >
                          <IconTrash />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Правая инфо-панель диалога: профиль, заметка, общие серверы, закреп, медиа */}
      {view === 'home' && activeDmUser && !(callPeer && callPeer.id === activeDmUser.id) && (
        <aside className={'info-panel' + (infoOpen ? '' : ' closed')}>
          <div className="info-panel-inner">
          <div className="info-profile">
            <Avatar name={nameOf(activeDmUser)} url={activeDmUser.avatarUrl} className="info-avatar">
              <span className={(onlineIds.has(activeDmUser.id) ? 'online-dot' : 'offline-dot') + ' big'} />
            </Avatar>
            <div className="info-name">{nameOf(activeDmUser)}</div>
            <div className={'info-status' + (onlineIds.has(activeDmUser.id) ? ' online' : '')}>
              {onlineIds.has(activeDmUser.id) ? 'в сети' : formatLastSeen(activeDmUser.lastSeenAt)}
            </div>
          </div>

          {activeDmIsFriend && (
            <div className="info-note">
              <div className="info-note-head">
                ✏️ Ник для друга
              </div>
              <input
                className="info-nick-input"
                value={nicknames[activeDmUser.id] || ''}
                onChange={(e) => changeNickname(activeDmUser!.id, e.target.value)}
                placeholder={nameOf(activeDmUser)}
                maxLength={32}
              />
              <div className="info-nick-hint">Видите только вы</div>
            </div>
          )}

          <div className="info-note">
            <div className="info-note-head">
              <IconSettings />
              Добавить заметку
            </div>
            <textarea
              className="info-note-input"
              value={notes[activeDmUser.id] || ''}
              onChange={(e) => saveNote(activeDmUser!.id, e.target.value)}
              placeholder="Нажмите, чтобы добавить заметку для этого пользователя"
              rows={2}
            />
          </div>

          <div className="info-section">
            <div className="info-section-title">Общие серверы — {mutualServers.length}</div>
            {mutualServers.length === 0 ? (
              <div className="info-empty-sm">Нет общих серверов</div>
            ) : (
              mutualServers.map((s) => (
                <button key={s.id} className="info-server" onClick={() => selectServer(s)}>
                  <span className="info-server-icon">{initial(s.name)}</span>
                  <span className="info-server-meta">
                    <span className="info-server-name">{s.name}</span>
                    <span className="info-server-sub">{s.members.length} участн.</span>
                  </span>
                  <span className="info-server-arrow">›</span>
                </button>
              ))
            )}
          </div>

          <div className="info-section">
            <div className="info-section-title pin">
              <span>Закреплённые сообщения</span>
              <IconPin />
            </div>
            <div className="info-empty-sm">Закреплённых сообщений нет</div>
          </div>

          <div className="info-section">
            <div className="info-section-title">
              <span>Медиа, ссылки и файлы</span>
              <span className="info-section-arrow">›</span>
            </div>
            {dmLinks.length === 0 && dmFiles.length === 0 ? (
              <div className="info-media-empty">
                <span className="info-media-emptytitle">Файлов пока нет</span>
                <span className="info-media-emptysub">Отправленные файлы и ссылки появятся здесь</span>
              </div>
            ) : (
              <>
                {dmFiles.length > 0 && (
                  <div className="info-files">
                    {dmFiles.map((m) =>
                      m.attachmentType?.startsWith('image/') ? (
                        <a
                          key={m.id}
                          className="info-file img"
                          href={fileUrl(m.attachmentUrl!)}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          <img src={fileUrl(m.attachmentUrl!)} alt="" loading="lazy" />
                        </a>
                      ) : (
                        <a
                          key={m.id}
                          className="info-file doc"
                          href={fileUrl(m.attachmentUrl!)}
                          download={m.attachmentName ?? true}
                          title={m.attachmentName ?? 'файл'}
                        >
                          📄
                        </a>
                      )
                    )}
                  </div>
                )}
                {dmLinks.length > 0 && (
                  <div className="info-links">
                    {dmLinks.map((l, i) => (
                      <a key={l.id + ':' + i} className="info-link" href={l.url} target="_blank" rel="noreferrer noopener">
                        <span className="info-link-ic">🔗</span>
                        <span className="info-link-url">{l.url.replace(/^https?:\/\//, '')}</span>
                      </a>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          </div>
        </aside>
      )}

      {/* Колонка участников сервера: «в сети» / «не в сети» (только члены этого сервера) */}
      {view === 'server' && showMembers && (
      <aside className="members">
        <div className="members-head">Участники</div>
        <div className="members-title">В сети — {onlineMembers.length}</div>
        {onlineMembers.map((u) => (
          <div className="member" key={u.id}>
            <Avatar name={nameOf(u)} url={u.avatarUrl} className="avatar small">
              <span className="online-dot" />
            </Avatar>
            <div className="member-meta">
              <span className="member-name">
                {nameOf(u)}
                {u.id === user.id ? ' (ты)' : ''}
              </span>
              <span className="member-status online">В сети</span>
            </div>
            {memberBadge(u.id)}
          </div>
        ))}
        {offlineMembers.length > 0 && (
          <>
            <div className="members-title">Не в сети — {offlineMembers.length}</div>
            {offlineMembers.map((u) => (
              <div className="member offline" key={u.id}>
                <Avatar name={nameOf(u)} url={u.avatarUrl} className="avatar small">
                  <span className="offline-dot" />
                </Avatar>
                <div className="member-meta">
                  <span className="member-name">
                    {nameOf(u)}
                    {u.id === user.id ? ' (ты)' : ''}
                  </span>
                  <span className="member-status">{formatLastSeen(u.lastSeenAt)}</span>
                </div>
                {memberBadge(u.id)}
              </div>
            ))}
          </>
        )}
      </aside>
      )}

      {/* Модальные окна */}
      {modal && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <button className="modal-x" onClick={closeModal} title="Закрыть" aria-label="Закрыть">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
            {modal === 'addToCall' ? (
              <>
                <h2>Добавить в звонок</h2>
                <p className="hint-text">Позовите друга — он присоединится к текущему разговору.</p>
                <div className="call-add-list">
                  {friends.filter((f) => !participants.some((p) => p.username === f.username)).length === 0 ? (
                    <div className="info-empty-sm">Некого добавить — все друзья уже в звонке.</div>
                  ) : (
                    friends
                      .filter((f) => !participants.some((p) => p.username === f.username))
                      .map((f) => (
                        <button key={f.id} className="call-add-row" onClick={() => inviteToCall(f)}>
                          <Avatar name={nameOf(f)} url={f.avatarUrl} className="avatar small">
                            <span className={onlineIds.has(f.id) ? 'online-dot' : 'offline-dot'} />
                          </Avatar>
                          <span className="call-add-name">{nameOf(f)}</span>
                          <span className="call-add-go">Позвать ›</span>
                        </button>
                      ))
                  )}
                </div>
              </>
            ) : modal === 'invite' ? (
              <>
                <h2>Код приглашения</h2>
                <p className="hint-text">Передай этот код — по нему можно вступить в «{activeServer?.name}».</p>
                {modalError ? (
                  <div className="error">{modalError}</div>
                ) : (
                  <div className="invite-code">
                    <code>{inviteCode || '…'}</code>
                    <button className="copy" onClick={copyInvite} disabled={!inviteCode}>
                      {copied ? 'Скопировано ✓' : 'Копировать'}
                    </button>
                  </div>
                )}
                <div className="modal-actions">
                  <button className="primary" onClick={closeModal}>
                    Готово
                  </button>
                </div>
              </>
            ) : modal === 'deleteServer' ? (
              <>
                <h2>Удалить сервер?</h2>
                <p className="hint-text">
                  Сервер «{activeServer?.name}» и все его каналы и сообщения будут удалены безвозвратно.
                </p>
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="button" className="primary danger" onClick={deleteServer}>
                    Удалить
                  </button>
                </div>
              </>
            ) : modal === 'renameServer' ? (
              <>
                <h2>Переименовать сервер</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder="Название сервера"
                />
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="button" className="primary" onClick={renameServer}>
                    Сохранить
                  </button>
                </div>
              </>
            ) : modal === 'channelSettings' ? (
              <>
                <h2>Настройки канала</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder="название-канала"
                />
                {modalError && <div className="error">{modalError}</div>}
                <div className="settings-actions">
                  <button type="button" className="primary" onClick={renameChannel}>
                    Сохранить имя
                  </button>
                  {settingsChannel?.type === 'text' && (
                    <button type="button" className="btn-warn" onClick={clearChannel}>
                      🧹 Очистить чат
                    </button>
                  )}
                  <button type="button" className="btn-danger" onClick={deleteChannel}>
                    🗑 Удалить канал
                  </button>
                </div>
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Закрыть
                  </button>
                </div>
              </>
            ) : modal === 'adminUsers' ? (
              <>
                <h2>Пользователи</h2>
                <p className="hint-text">
                  Всего: {adminUsers.length}. Удаление аккаунта необратимо — вместе с его серверами и сообщениями.
                </p>
                {modalError && <div className="error">{modalError}</div>}
                <div className="admin-user-list">
                  {adminUsers.map((u) => (
                    <div className="admin-user-row" key={u.id}>
                      <div className="avatar small" style={{ background: avatarColor(u.username) }}>
                        {initial(u.username)}
                      </div>
                      <div className="au-meta">
                        <span className="au-name">
                          {u.username}
                          {u.id === user.id ? ' (ты)' : ''}
                        </span>
                        <span className="au-stats">
                          {u._count.messages} сообщ. · {u._count.ownedServers} серв.
                        </span>
                      </div>
                      {u.id !== user.id && (
                        <button
                          type="button"
                          className="btn-danger small"
                          onClick={() => deleteUser(u.id, u.username)}
                          title="Удалить пользователя"
                        >
                          🗑
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Закрыть
                  </button>
                </div>
              </>
            ) : modal === 'settings' ? (
              <>
                <h2>Настройки</h2>

                <label className="settings-label">Аватар</label>
                <div className="settings-avatar">
                  <Avatar name={displayOf(user)} url={user.avatarUrl} className="settings-av" />
                  <div className="settings-avatar-actions">
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={pickAvatarFile}
                    />
                    <button
                      type="button"
                      className="primary small"
                      onClick={() => avatarInputRef.current?.click()}
                      disabled={avatarBusy}
                    >
                      Загрузить картинку
                    </button>
                    {user.avatarUrl && (
                      <button type="button" className="ghost-btn" onClick={removeAvatar} disabled={avatarBusy}>
                        Убрать
                      </button>
                    )}
                  </div>
                </div>

                <label className="settings-label">Ник для отображения</label>
                <div className="settings-row">
                  <input
                    className="settings-input"
                    value={nickInput}
                    onChange={(e) => setNickInput(e.target.value)}
                    placeholder={user.username}
                    maxLength={32}
                  />
                  <button type="button" className="primary small" onClick={saveDisplayName}>
                    Сохранить
                  </button>
                </div>
                <div className="settings-hint">Логин для входа: {user.username}</div>

                <label className="settings-label">Микрофон</label>
                <select className="settings-select" value={micId} onChange={(e) => pickMic(e.target.value)}>
                  <option value="">По умолчанию</option>
                  {audioInputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || 'Микрофон ' + d.deviceId.slice(0, 6)}
                    </option>
                  ))}
                </select>

                <label className="settings-label">Динамик</label>
                <select className="settings-select" value={spkId} onChange={(e) => pickSpk(e.target.value)}>
                  <option value="">По умолчанию</option>
                  {audioOutputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || 'Динамик ' + d.deviceId.slice(0, 6)}
                    </option>
                  ))}
                </select>

                <label className="settings-label">Обработка микрофона</label>
                <div className="settings-toggles">
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Шумоподавление</span>
                      <span className="toggle-sub">Убирает фоновый шум: клавиатуру, вентилятор, гул</span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={audioProcessing.noiseSuppression}
                      onChange={() => toggleAudioProc('noiseSuppression')}
                    />
                  </label>
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Эхоподавление</span>
                      <span className="toggle-sub">Убирает эхо от динамиков, попавшее в микрофон</span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={audioProcessing.echoCancellation}
                      onChange={() => toggleAudioProc('echoCancellation')}
                    />
                  </label>
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Автоусиление громкости</span>
                      <span className="toggle-sub">Выравнивает громкость, если говоришь тихо или громко</span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={audioProcessing.autoGainControl}
                      onChange={() => toggleAudioProc('autoGainControl')}
                    />
                  </label>
                </div>
                <div className="settings-hint">Применяется сразу, даже во время разговора</div>

                {settingsMsg && <div className="add-friend-msg">{settingsMsg}</div>}

                <div className="settings-actions">
                  <button type="button" className="primary" onClick={() => openModal('changePassword')}>
                    🔑 Сменить пароль
                  </button>
                  {isAdmin && (
                    <button type="button" className="primary" onClick={() => openModal('adminUsers')}>
                      👥 Пользователи
                    </button>
                  )}
                  <button type="button" className="btn-danger" onClick={handleLogout}>
                    ⎋ Выйти из аккаунта
                  </button>
                </div>
              </>
            ) : modal === 'changePassword' ? (
              <>
                <h2>Сменить пароль</h2>
                {pwOk ? (
                  <>
                    <p className="hint-text">Пароль изменён ✓</p>
                    <div className="modal-actions">
                      <button type="button" className="primary" onClick={closeModal}>
                        Готово
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <input
                      type="password"
                      autoFocus
                      value={pwCurrent}
                      onChange={(e) => setPwCurrent(e.target.value)}
                      placeholder="Текущий пароль"
                    />
                    <input
                      type="password"
                      value={pwNew}
                      onChange={(e) => setPwNew(e.target.value)}
                      placeholder="Новый пароль (минимум 6 символов)"
                    />
                    {modalError && <div className="error">{modalError}</div>}
                    <div className="modal-actions">
                      <button type="button" className="link" onClick={closeModal}>
                        Отмена
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={changePassword}
                        disabled={!pwCurrent || !pwNew}
                      >
                        Сменить
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <form onSubmit={submitModal}>
                <h2>{modalTitle}</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder={
                    modal === 'server'
                      ? 'Название сервера'
                      : modal === 'channel'
                        ? 'название-канала'
                        : modal === 'category'
                        ? 'название-категории'
                        : 'вставь код приглашения'
                  }
                />
                {modal === 'channel' && (
                  <div className="type-toggle" style={{ flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                      <button
                        type="button"
                        className={'type-opt' + (channelType === 'text' ? ' active' : '')}
                        onClick={() => setChannelType('text')}
                      >
                        # Текстовый
                      </button>
                      <button
                        type="button"
                        className={'type-opt' + (channelType === 'voice' ? ' active' : '')}
                        onClick={() => setChannelType('voice')}
                      >
                        🔊 Голосовой
                      </button>
                    </div>
                    {activeServer?.categories && activeServer.categories.length > 0 && (
                      <select className="cmu-set-input" value={channelCategory || ''} onChange={e => setChannelCategory(e.target.value || null)} style={{ padding: '12px', borderRadius: '4px', background: 'var(--bg-input)', color: 'var(--text-base)', border: 'none', width: '100%' }}>
                        <option value="">Без категории</option>
                        {activeServer.categories.map(cat => <option key={cat.id} value={cat.id}>{cat.name}</option>)}
                      </select>
                    )}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: 'var(--text-bright)', marginTop: 8 }}>
                      <input type="checkbox" checked={isChannelPrivate} onChange={e => setIsChannelPrivate(e.target.checked)} style={{ width: 18, height: 18 }} />
                      Приватный канал (Админы/Модераторы)
                    </label>
                  </div>
                )}
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  {modal === 'server' && (
                    <button type="button" className="link left" onClick={() => openModal('join')}>
                      Войти по коду
                    </button>
                  )}
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="submit" className="primary">
                    {modal === 'join' ? 'Войти' : 'Создать'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Входящий звонок */}
      {incomingCall && (
        <div className="modal-overlay">
          <div className="modal call-incoming">
            <Avatar
              name={nameOf(incomingCall.from)}
              url={incomingCall.from.avatarUrl}
              className="avatar call-avatar"
            />
            <h2>{nameOf(incomingCall.from)}</h2>
            <p className="hint-text">Входящий звонок…</p>
            <div className="call-actions">
              <button className="call-accept" onClick={acceptCall}>
                📞 Принять
              </button>
              <button className="call-decline" onClick={declineCall}>
                📵 Отклонить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Короткая заметка о звонке («отклонён» / «не в сети») */}
      {callNote && <div className="call-note">{callNote}</div>}

      {/* Кроп/зум аватарки */}
      {avatarSrc && (
        <AvatarCropper src={avatarSrc} busy={avatarBusy} onCancel={closeCropper} onSave={saveAvatarBlob} />
      )}

      {/* Сюда LiveKit добавляет невидимые аудио-элементы собеседников */}
      <div ref={audioContainerRef} style={{ display: 'none' }} />
    </div>
  )
}
