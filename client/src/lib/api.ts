import { Capacitor } from '@capacitor/core'

// Обёртка над fetch для общения с сервером по HTTP.
// Адрес сервера зависит от того, где запущен клиент:
//  - разработка                 → локальный сервер 127.0.0.1:3001
//  - нативная сборка (Android)  → абсолютный прод-адрес: страница внутри Capacitor
//                                 грузится с https://localhost, и origin указал бы не туда
//  - веб (сервер сам отдаёт билд) → тот же origin, откуда открыта страница
const PROD_API = 'https://voxgrid.duckdns.org'
const BASE = import.meta.env.DEV
  ? 'http://127.0.0.1:3001'
  : Capacitor.isNativePlatform()
    ? PROD_API
    : window.location.origin

// Абсолютный адрес файла на сервере. В dev страница на :5173, а файлы на :3001 —
// относительный «/uploads/..» вёл бы не туда, поэтому префиксим BASE.
export function fileUrl(path: string): string {
  return `${BASE}${path}`
}

// Ошибка запроса с HTTP-статусом — чтобы отличать 401 (токен невалиден → на логин)
// от недоступности/перегрузки сервера (сеть/5xx/таймаут → сессию НЕ рвём).
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request(path: string, options: RequestInit = {}, token: string | null = null) {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined)
  }
  // Content-Type ставим только когда есть тело — иначе Fastify ругается на пустой body у DELETE
  if (options.body) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`

  // Таймаут, чтобы запрос не висел вечно на перегруженном сервере
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20000)
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, { ...options, headers, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data.error || `Ошибка ${res.status}`, res.status)
  return data
}

export const api = {
  register: (username: string, password: string, displayName?: string) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password, displayName }) }),

  login: (username: string, password: string) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),

  me: (token: string) => request('/auth/me', {}, token),

  changePassword: (currentPassword: string, newPassword: string, token: string) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }, token),

  changeDisplayName: (displayName: string, token: string) =>
    request('/auth/display-name', { method: 'POST', body: JSON.stringify({ displayName }) }, token),

  // Установить (url из /uploads) или убрать (null) аватарку
  setAvatar: (url: string | null, token: string) =>
    request('/auth/avatar', { method: 'POST', body: JSON.stringify({ url }) }, token),

  // Загрузка файла-вложения. Content-Type НЕ ставим вручную — браузер сам пропишет
  // multipart-границу. Возвращает { url, name, type, size }.
  uploadFile: async (file: File, token: string) => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`${BASE}/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`)
    return data as { url: string; name: string; type: string; size: number }
  },

  getServers: (token: string) => request('/servers', {}, token),

  getMessages: (channelId: string, token: string) =>
    request(`/channels/${channelId}/messages`, {}, token),

  createServer: (name: string, token: string) =>
    request('/servers', { method: 'POST', body: JSON.stringify({ name }) }, token),

  createChannel: (serverId: string, name: string, token: string, type: string = 'text') =>
    request(`/servers/${serverId}/channels`, { method: 'POST', body: JSON.stringify({ name, type }) }, token),

  createInvite: (serverId: string, token: string) =>
    request(`/servers/${serverId}/invites`, { method: 'POST', body: JSON.stringify({}) }, token),

  joinByCode: (code: string, token: string) =>
    request(`/invites/${code}/join`, { method: 'POST', body: JSON.stringify({}) }, token),

  // Получить токен (пропуск) для входа в голосовую комнату LiveKit
  livekitToken: (room: string, token: string) =>
    request(`/livekit/token?room=${encodeURIComponent(room)}`, {}, token),

  deleteServer: (serverId: string, token: string) =>
    request(`/servers/${serverId}`, { method: 'DELETE' }, token),

  renameServer: (serverId: string, name: string, token: string) =>
    request(`/servers/${serverId}`, { method: 'PATCH', body: JSON.stringify({ name }) }, token),

  renameChannel: (channelId: string, name: string, token: string) =>
    request(`/channels/${channelId}`, { method: 'PATCH', body: JSON.stringify({ name }) }, token),

  deleteChannel: (channelId: string, token: string) =>
    request(`/channels/${channelId}`, { method: 'DELETE' }, token),

  clearChannelMessages: (channelId: string, token: string) =>
    request(`/channels/${channelId}/messages`, { method: 'DELETE' }, token),

  // --- Администрирование (доступно только админу) ---
  adminListUsers: (token: string) => request('/admin/users', {}, token),

  adminDeleteUser: (userId: string, token: string) =>
    request(`/admin/users/${userId}`, { method: 'DELETE' }, token),

  // --- Друзья ---
  listFriends: (token: string) => request('/friends', {}, token),
  listFriendRequests: (token: string) => request('/friends/requests', {}, token),
  sendFriendRequest: (username: string, token: string) =>
    request('/friends/requests', { method: 'POST', body: JSON.stringify({ username }) }, token),
  acceptFriendRequest: (id: string, token: string) =>
    request(`/friends/requests/${id}/accept`, { method: 'POST', body: JSON.stringify({}) }, token),
  declineFriendRequest: (id: string, token: string) =>
    request(`/friends/requests/${id}`, { method: 'DELETE' }, token),
  removeFriend: (userId: string, token: string) =>
    request(`/friends/${userId}`, { method: 'DELETE' }, token),

  // Персональные ники для друзей (видны только мне)
  getNicknames: (token: string) => request('/friends/nicknames', {}, token),
  setNickname: (userId: string, nickname: string, token: string) =>
    request('/friends/nickname', { method: 'POST', body: JSON.stringify({ userId, nickname }) }, token),

  // --- Личные сообщения ---
  listConversations: (token: string) => request('/dm', {}, token),
  getDmMessages: (userId: string, token: string) => request(`/dm/${userId}/messages`, {}, token),

  // --- Push-уведомления (FCM, нативная сборка) ---
  registerPush: (token: string, authToken: string) =>
    request('/push/register', { method: 'POST', body: JSON.stringify({ token, platform: 'android' }) }, authToken),
  unregisterPush: (token: string, authToken: string) =>
    request('/push/unregister', { method: 'POST', body: JSON.stringify({ token }) }, authToken),

  // --- Непрочитанное ---
  getUnread: (token: string) => request('/unread', {}, token),
  markRead: (kind: 'channel' | 'dm', refId: string, token: string) =>
    request('/read', { method: 'POST', body: JSON.stringify({ kind, refId }) }, token)
}
