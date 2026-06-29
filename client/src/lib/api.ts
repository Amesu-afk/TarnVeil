import { Capacitor } from '@capacitor/core'

export interface Category {
  id: string
  name: string
  serverId: string
  position?: number
}

export interface Channel {
  id: string
  name: string
  type: string
  serverId: string
  categoryId?: string | null
  isPrivate?: boolean
}

export interface Membership {
  id?: string
  userId: string
  serverId: string
  role: 'owner' | 'admin' | 'moderator' | 'member'
  rulesAccepted?: boolean
}

export interface Server {
  id: string
  name: string
  description?: string | null
  avatarUrl?: string | null
  bannerUrl?: string | null
  ownerId: string
  onboardingEnabled?: boolean
  rules?: string | null
  channels: Channel[]
  categories?: Category[]
  members: Membership[]
}


// Обёртка над fetch для общения с сервером по HTTP.
// Адрес сервера зависит от того, где запущен клиент:
//  - разработка                 → локальный сервер 127.0.0.1:3001
//  - нативная сборка (Android)  → абсолютный прод-адрес: страница внутри Capacitor
//                                 грузится с https://localhost, и origin указал бы не туда
//  - веб (сервер сам отдаёт билд) → тот же origin, откуда открыта страница
const PROD_API = 'https://tarnveil.ru'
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

  // Удалить свой аккаунт (с подтверждением паролем)
  deleteAccount: (password: string, token: string) =>
    request('/auth/delete', { method: 'POST', body: JSON.stringify({ password }) }, token),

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

  getMessages: (channelId: string, token: string, search?: string) =>
    request(`/channels/${channelId}/messages${search ? `?search=${encodeURIComponent(search)}` : ''}`, {}, token),

  createServer: (name: string, token: string) =>
    request('/servers', { method: 'POST', body: JSON.stringify({ name }) }, token),

  createChannel: (serverId: string, name: string, token: string, type: string = 'text', categoryId?: string | null, isPrivate?: boolean) =>
    request(`/servers/${serverId}/channels`, { method: 'POST', body: JSON.stringify({ name, type, categoryId, isPrivate }) }, token),

  createCategory: (serverId: string, name: string, token: string) =>
    request(`/servers/${serverId}/categories`, { method: 'POST', body: JSON.stringify({ name }) }, token),

  acceptRules: (serverId: string, token: string) =>
    request(`/servers/${serverId}/accept-rules`, { method: 'POST', body: JSON.stringify({}) }, token),

  createInvite: (serverId: string, token: string, data?: { maxUses?: number; expiresIn?: number }) =>
    request(`/servers/${serverId}/invites`, { method: 'POST', body: JSON.stringify(data || {}) }, token),

  getAuditLog: (serverId: string, token: string) =>
    request(`/servers/${serverId}/audit`, {}, token),

  joinByCode: (code: string, token: string) =>
    request(`/invites/${code}/join`, { method: 'POST', body: JSON.stringify({}) }, token),

  // Назначить роль участнику сообщества (администратор/модератор/участник)
  setMemberRole: (serverId: string, userId: string, role: 'admin' | 'moderator' | 'member', token: string) =>
    request(`/servers/${serverId}/members/${userId}/role`, { method: 'POST', body: JSON.stringify({ role }) }, token),

  // Получить токен (пропуск) для входа в голосовую комнату LiveKit
  livekitToken: (room: string, token: string) =>
    request(`/livekit/token?room=${encodeURIComponent(room)}`, {}, token),

  deleteServer: (serverId: string, token: string) =>
    request(`/servers/${serverId}`, { method: 'DELETE' }, token),

  updateServer: (serverId: string, data: { name?: string; description?: string | null; avatarUrl?: string | null; bannerUrl?: string | null; onboardingEnabled?: boolean; rules?: string | null }, token: string) =>
    request(`/servers/${serverId}`, { method: 'PATCH', body: JSON.stringify(data) }, token),
  transferServerOwner: (serverId: string, newOwnerId: string, token: string) =>
    request(`/servers/${serverId}/transfer-owner`, { method: 'POST', body: JSON.stringify({ newOwnerId }) }, token),
  addServerMembers: (serverId: string, memberIds: string[], token: string) =>
    request(`/servers/${serverId}/members`, { method: 'POST', body: JSON.stringify({ memberIds }) }, token),
  removeServerMember: (serverId: string, userId: string, token: string) =>
    request(`/servers/${serverId}/members/${userId}`, { method: 'DELETE' }, token),
  muteServerMember: (serverId: string, userId: string, data: { reason?: string; duration?: number }, token: string) =>
    request(`/servers/${serverId}/members/${userId}/mute`, { method: 'POST', body: JSON.stringify(data) }, token),
  unmuteServerMember: (serverId: string, userId: string, token: string) =>
    request(`/servers/${serverId}/members/${userId}/unmute`, { method: 'POST', body: JSON.stringify({}) }, token),
  banServerMember: (serverId: string, userId: string, data: { reason?: string; duration?: number }, token: string) =>
    request(`/servers/${serverId}/members/${userId}/ban`, { method: 'POST', body: JSON.stringify(data) }, token),
  unbanServerMember: (serverId: string, userId: string, token: string) =>
    request(`/servers/${serverId}/members/${userId}/unban`, { method: 'POST', body: JSON.stringify({}) }, token),
  kickServerMember: (serverId: string, userId: string, data: { reason?: string }, token: string) =>
    request(`/servers/${serverId}/members/${userId}/kick`, { method: 'POST', body: JSON.stringify(data) }, token),
  getServerBans: (serverId: string, token: string) =>
    request(`/servers/${serverId}/bans`, {}, token),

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
  adminListReports: (token: string, all = false) =>
    request(`/admin/reports${all ? '?all=1' : ''}`, {}, token),
  adminResolveReport: (id: string, token: string) =>
    request(`/admin/reports/${id}/resolve`, { method: 'POST', body: JSON.stringify({}) }, token),
  // Бан: days = число дней или null/0 = бессрочно
  adminBanUser: (userId: string, reason: string, days: number | null, token: string) =>
    request(`/admin/users/${userId}/ban`, { method: 'POST', body: JSON.stringify({ reason, days }) }, token),
  adminUnbanUser: (userId: string, token: string) =>
    request(`/admin/users/${userId}/unban`, { method: 'POST', body: JSON.stringify({}) }, token),
  adminAuditLog: (token: string) => request('/admin/audit', {}, token),
  adminStats: (token: string) => request('/admin/stats', {}, token),

  // --- Ключи E2EE лички ---
  keysMe: (token: string) => request('/keys/me', {}, token),
  keysInit: (pubKey: string, encPrivKey: string, token: string) =>
    request('/keys/init', { method: 'POST', body: JSON.stringify({ pubKey, encPrivKey }) }, token),
  keysRewrap: (encPrivKey: string, token: string) =>
    request('/keys/rewrap', { method: 'POST', body: JSON.stringify({ encPrivKey }) }, token),
  keysOf: (userId: string, token: string) => request(`/keys/${userId}`, {}, token),

  // --- Блокировки ---
  listBlocks: (token: string) => request('/blocks', {}, token),
  blockUser: (userId: string, token: string) =>
    request(`/blocks/${userId}`, { method: 'POST', body: JSON.stringify({}) }, token),
  unblockUser: (userId: string, token: string) =>
    request(`/blocks/${userId}`, { method: 'DELETE' }, token),

  // --- Жалобы (модерация UGC) ---
  report: (targetType: string, targetId: string, reason: string, token: string) =>
    request('/reports', { method: 'POST', body: JSON.stringify({ targetType, targetId, reason }) }, token),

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
  deleteDmConversation: (userId: string, token: string) =>
    request(`/dm/${userId}`, { method: 'DELETE' }, token),
  getDmMessages: (userId: string, token: string, before?: string, limit = 50) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (before) params.set('before', before)
    return request(`/dm/${userId}/messages?${params}`, {}, token)
  },
  getCommonServers: (userId: string, token: string) => request(`/dm/${userId}/common-servers`, {}, token),
  getPinnedDms: (userId: string, token: string) => request(`/dm/${userId}/pinned`, {}, token),
  togglePinDm: (messageId: string, token: string) =>
    request(`/dm/messages/${messageId}/pin`, { method: 'POST', body: JSON.stringify({}) }, token),

  // --- Малые групповые диалоги ---
  listGroupDms: (token: string) => request('/group-dms', {}, token),
  createGroupDm: (name: string, memberIds: string[], token: string) =>
    request('/group-dms', { method: 'POST', body: JSON.stringify({ name, memberIds }) }, token),
  getGroupDmMessages: (groupId: string, token: string, before?: string, limit = 50) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (before) params.set('before', before)
    return request(`/group-dms/${groupId}/messages?${params}`, {}, token)
  },
  markGroupDmRead: (groupId: string, token: string) =>
    request(`/group-dms/${groupId}/read`, { method: 'POST', body: JSON.stringify({}) }, token),
  leaveGroupDm: (groupId: string, token: string) =>
    request(`/group-dms/${groupId}/leave`, { method: 'POST', body: JSON.stringify({}) }, token),
  updateGroupDm: (groupId: string, data: { name?: string; avatarUrl?: string | null }, token: string) =>
    request(`/group-dms/${groupId}`, { method: 'PATCH', body: JSON.stringify(data) }, token),
  addGroupDmMembers: (groupId: string, memberIds: string[], token: string) =>
    request(`/group-dms/${groupId}/members`, { method: 'POST', body: JSON.stringify({ memberIds }) }, token),
  removeGroupDmMember: (groupId: string, userId: string, token: string) =>
    request(`/group-dms/${groupId}/members/${userId}`, { method: 'DELETE' }, token),
  deleteGroupDm: (groupId: string, token: string) =>
    request(`/group-dms/${groupId}`, { method: 'DELETE' }, token),

  // --- Push-уведомления (FCM, нативная сборка) ---
  registerPush: (token: string, authToken: string) =>
    request('/push/register', { method: 'POST', body: JSON.stringify({ token, platform: 'android' }) }, authToken),
  unregisterPush: (token: string, authToken: string) =>
    request('/push/unregister', { method: 'POST', body: JSON.stringify({ token }) }, authToken),

  // --- Форум (обсуждения / посты / реакции) ---
  listDiscussions: (serverId: string, token: string) => request(`/servers/${serverId}/discussions`, {}, token),
  createDiscussion: (
    serverId: string,
    data: { title: string; content?: string; tags?: string[] },
    token: string
  ) => request(`/servers/${serverId}/discussions`, { method: 'POST', body: JSON.stringify(data) }, token),
  getDiscussion: (id: string, token: string) => request(`/discussions/${id}`, {}, token),
  addPost: (
    discussionId: string,
    data: { content: string; parentId?: string; attachment?: { url: string; name: string; type: string; size: number } },
    token: string
  ) => request(`/discussions/${discussionId}/posts`, { method: 'POST', body: JSON.stringify(data) }, token),
  toggleReaction: (postId: string, emoji: string, token: string) =>
    request(`/posts/${postId}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) }, token),
  pinDiscussion: (id: string, token: string) =>
    request(`/discussions/${id}/pin`, { method: 'POST', body: JSON.stringify({}) }, token),
  deleteDiscussion: (id: string, token: string) => request(`/discussions/${id}`, { method: 'DELETE' }, token),
  deletePost: (id: string, token: string) => request(`/posts/${id}`, { method: 'DELETE' }, token),

  // --- События / встречи ---
  listEvents: (serverId: string, token: string) => request(`/servers/${serverId}/events`, {}, token),
  createEvent: (
    serverId: string,
    data: { title: string; description?: string; startAt: string; durationMin?: number; channelId?: string | null },
    token: string
  ) => request(`/servers/${serverId}/events`, { method: 'POST', body: JSON.stringify(data) }, token),
  rsvpEvent: (eventId: string, status: 'going' | 'declined', token: string) =>
    request(`/events/${eventId}/rsvp`, { method: 'POST', body: JSON.stringify({ status }) }, token),
  deleteEvent: (eventId: string, token: string) => request(`/events/${eventId}`, { method: 'DELETE' }, token),
  upcomingEvents: (token: string) => request('/events/upcoming', {}, token),

  // --- Непрочитанное ---
  getUnread: (token: string) => request('/unread', {}, token),
  markRead: (kind: 'channel' | 'dm', refId: string, token: string) =>
    request('/read', { method: 'POST', body: JSON.stringify({ kind, refId }) }, token)
}
