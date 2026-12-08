import { Capacitor } from '@capacitor/core'
import { IS_DESKTOP } from '../platform/platform'
import { adoptRenewedToken, currentToken } from './sessionToken'

export { IS_DESKTOP, IS_ELECTRON, IS_TAURI } from '../platform/platform'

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
  bannerFit?: 'contain' | 'cover' | 'stretch'
  ownerId: string
  onboardingEnabled?: boolean
  // Открытое сообщество: видно в глобальном поиске и вступает в один клик
  // (см. POST /servers/:id/join). Выключается в настройках сообщества.
  isDiscoverable?: boolean
  rules?: string | null
  channels: Channel[]
  categories?: Category[]
  // Первые MEMBERS_PREVIEW_LIMIT участников. Полный состав — /servers/:id/members.
  members: Membership[]
  memberCount?: number
  myRole?: 'owner' | 'admin' | 'moderator' | 'member'
}

// Находка глобального поиска: человек, которого нет в друзьях (карточка профиля
// сама разберётся, друг ли он). Поля — как userCardSelect на сервере.
export interface GlobalUserHit {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
}

// Находка глобального поиска: ОТКРЫТОЕ сообщество, где пользователь ещё не участник.
export interface GlobalServerHit {
  id: string
  name: string
  description?: string | null
  avatarUrl?: string | null
  memberCount: number
}

// Официальное сообщество платформы для экрана первого входа: карточка со составом
// и приветственным чатом (закреплённое обсуждение). Отдельный тип от Server —
// здесь не структура сообщества, а витрина: счётчик участников и несколько аватарок.
export interface WelcomeCommunity {
  id: string
  name: string
  description?: string | null
  avatarUrl?: string | null
  bannerUrl?: string | null
  bannerFit?: 'contain' | 'cover' | 'stretch'
  memberCount: number
  members: Array<{ id: string; username: string; displayName?: string | null; avatarUrl?: string | null }>
  isMember: boolean
  welcomeDiscussionId: string | null
  welcomeDiscussionTitle: string | null
  welcomeDiscussionPosts: number
  welcomeDiscussionUpdatedAt: string | null
}

// Строка списка сообществ в админке (вкладка «Сообщества»)
export interface AdminServer {
  id: string
  name: string
  description?: string | null
  avatarUrl?: string | null
  isOfficial: boolean
  createdAt: string
  ownerName: string
  memberCount: number
  discussionCount: number
}


// Обёртка над fetch для общения с сервером по HTTP.
// Адрес сервера зависит от того, где запущен клиент:
//  - разработка                 → локальный сервер 127.0.0.1:3001
//  - нативная сборка (Android)  → абсолютный прод-адрес: страница внутри Capacitor
//                                 грузится с https://localhost, и origin указал бы не туда
//  - desktop-оболочка           → абсолютный прод-адрес: Electron использует file://,
//                                 а Tauri — собственный локальный протокол
//  - веб (сервер сам отдаёт билд) → тот же origin, откуда открыта страница
const PROD_API = 'https://tarnveil.ru'
const DEV_HOST =
  typeof window !== 'undefined' && window.location.hostname
    ? window.location.hostname
    : 'localhost'
const DEV_API = `http://${DEV_HOST}:3001`
const BASE = import.meta.env.DEV
  ? DEV_API
  : Capacitor.isNativePlatform() || IS_DESKTOP
    ? PROD_API
    : window.location.origin
let activeBase = BASE

// Домен для ссылок, которые будут открывать ДРУГИЕ люди (инвайт, QR) — в отличие от BASE
// (адрес API), это адрес САМОГО клиента. На нативной Android-сборке страница открыта с
// https://localhost (WebView), а desktop-оболочка — с локального origin; ссылка оттуда никуда бы не вела —
// нужен настоящий прод-домен.
export function appOrigin(): string {
  return Capacitor.isNativePlatform() || IS_DESKTOP ? PROD_API : window.location.origin
}

// Адрес сервера для тех, кто вне модуля и не может вычислить его сам. Нужен service
// worker'у: в проде это тот же origin, а в разработке — отдельный порт, и «/read»
// без базы ушёл бы в дев-сервер Vite.
export function apiOrigin(): string {
  return activeBase
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)]
}

function devBaseCandidates(): string[] {
  if (!import.meta.env.DEV) return [activeBase]
  return unique([activeBase, DEV_API, 'http://127.0.0.1:3001', 'http://localhost:3001'])
}

async function fetchWithBaseFallback(
  path: string,
  makeOptions: (signal: AbortSignal) => RequestInit,
  callerSignal?: AbortSignal | null,
): Promise<Response> {
  let lastError: unknown = null

  for (const base of devBaseCandidates()) {
    const ctrl = new AbortController()
    const cancel = () => ctrl.abort()
    if (callerSignal?.aborted) throw new DOMException('Request cancelled', 'AbortError')
    callerSignal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => ctrl.abort(), 20000)
    try {
      const res = await fetch(`${base}${path}`, makeOptions(ctrl.signal))
      activeBase = base
      return res
    } catch (err) {
      lastError = err
    } finally {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', cancel)
    }
  }

  throw lastError
}

// Медиа-токен для просмотра файлов /uploads/ — сервер раздаёт их только своим
// (вложение лички видно лишь участникам переписки). <img src> не умеет слать
// Authorization-заголовок, поэтому подпись едет в query (?t=). Приходит вместе
// с ответом /auth/me (и login/register), периодически обновляется в App.tsx.
let mediaToken: string | null = null
export function setMediaToken(token: string | null | undefined) {
  mediaToken = token ?? null
}

// Абсолютный адрес файла на сервере. В dev страница на :5173, а файлы на :3001 —
// относительный «/uploads/..» вёл бы не туда, поэтому префиксим BASE.
// Для /uploads/ добавляем медиа-токен; url от /upload уже содержит ?u= — учитываем.
export function fileUrl(path: string): string {
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path
  let p = path.startsWith('/') ? path : `/${path}`
  if (mediaToken && p.startsWith('/uploads/')) {
    p += `${p.includes('?') ? '&' : '?'}t=${encodeURIComponent(mediaToken)}`
  }
  return `${BASE}${p}`
}

// Ошибка запроса с HTTP-статусом — чтобы отличать 401 (токен невалиден → на логин)
// от недоступности/перегрузки сервера (сеть/5xx/таймаут → сессию НЕ рвём).
export class ApiError extends Error {
  status: number
  data: {
    code?: string
    error?: string
    rescue?: { hasRecoveryCode?: boolean; hasEscrowBackup?: boolean }
    [key: string]: unknown
  } | null
  constructor(message: string, status: number, data?: ApiError['data']) {
    super(message)
    this.status = status
    this.data = data ?? null
  }
}

// Глобальная реакция на "сессия больше не годится" — регистрируется один раз в App.tsx,
// чтобы любой запрос (не только загрузочный /auth/me) мог мгновенно разлогинить или
// показать экран блокировки, если пользователя забанили прямо во время сессии.
export type AuthFailure =
  | { kind: 'unauthorized' }
  | { kind: 'banned'; message: string }
  | { kind: 'password_change_required' }
let authFailureHandler: ((failure: AuthFailure) => void) | null = null
export function setAuthFailureHandler(fn: ((failure: AuthFailure) => void) | null) {
  authFailureHandler = fn
}

async function request(path: string, options: RequestInit = {}, token: string | null = null) {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined)
  }
  // Content-Type ставим только когда есть тело — иначе Fastify ругается на пустой body у DELETE
  if (options.body) headers['Content-Type'] = 'application/json'
  // currentToken: после продления сессии уходит новый токен, хотя вызывающий держит старый
  if (token) headers.Authorization = `Bearer ${currentToken(token)}`

  // Таймаут, чтобы запрос не висел вечно на перегруженном сервере
  let res: Response
  try {
    res = await fetchWithBaseFallback(path, (signal) => ({ ...options, headers, signal }), options.signal)
  } catch (err) {
    // Отмена вызывающим — не таймаут сервера: вызывающий ждёт именно AbortError,
    // чтобы не показывать ошибку и не применять устаревший ответ.
    if (options.signal?.aborted) throw new DOMException('Request cancelled', 'AbortError')
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('Сервер слишком долго не отвечает', 0)
    }
    throw new ApiError('Не удалось связаться с сервером', 0)
  }
  const data = await res.json().catch(() => ({}))
  if (options.signal?.aborted) throw new DOMException('Request cancelled', 'AbortError')
  if (!res.ok) {
    // code:'banned' — отдельное поле именно для этого случая: обычных 403 "нет прав"
    // в проекте много (не участник сервера, недостаточно прав и т.п.), и их нельзя
    // перехватывать как бан.
    if (res.status === 401) authFailureHandler?.({ kind: 'unauthorized' })
    else if (res.status === 403 && data.code === 'banned') {
      authFailureHandler?.({ kind: 'banned', message: data.error })
    } else if (res.status === 403 && data.code === 'password_change_required') {
      authFailureHandler?.({ kind: 'password_change_required' })
    }
    throw new ApiError(data.error || `Ошибка ${res.status}`, res.status, data)
  }
  return data
}

export const api = {
  register: (username: string, password: string, displayName?: string) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password, displayName }) }),

  login: (username: string, password: string) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),

  // Возврат доступа по коду восстановления — для забывшего пароль. Уходит ОТПЕЧАТОК
  // кода (deriveRecoveryVerifier), а не сам код: код открывает переписку, и сервер
  // не должен его видеть. Сервер меняет пароль и рвёт все прежние сессии.
  recover: (username: string, recoveryVerifier: string, newPassword: string) =>
    request('/auth/recover', {
      method: 'POST',
      body: JSON.stringify({ username, recoveryVerifier, newPassword })
    }),

  // Гостевой вход: логин генерирует сервер, пароль — клиент (случайный, пользователю
  // не показывается; нужен здесь для настройки ключей E2EE при входе)
  guest: (password: string) => request('/auth/guest', { method: 'POST', body: JSON.stringify({ password }) }),

  // --- Вход по QR-коду (docs/qr-login-draft.md) ---
  // Секрет тикета всегда в теле, а не в адресе: URL попадает в журналы доступа.
  qrStart: (ephPub: string) =>
    request('/auth/qr/start', { method: 'POST', body: JSON.stringify({ ephPub }) }),
  qrStatus: (id: string, secret: string) =>
    request('/auth/qr/status', { method: 'POST', body: JSON.stringify({ id, secret }) }),
  qrLookup: (data: { id?: string; secret?: string; code?: string }, token: string) =>
    request('/auth/qr/lookup', { method: 'POST', body: JSON.stringify(data) }, token),
  qrApprove: (
    data: { id?: string; secret?: string; code?: string; envelope?: string | null },
    token: string
  ) => request('/auth/qr/approve', { method: 'POST', body: JSON.stringify(data) }, token),
  qrClaim: (id: string, secret: string) =>
    request('/auth/qr/claim', { method: 'POST', body: JSON.stringify({ id, secret }) }),

  // «Закрепить аккаунт»: гость задаёт свои логин и пароль, флаг isGuest снимается
  claimAccount: (
    username: string,
    password: string,
    token: string,
    encPrivKey?: string | null,
    pubKey?: string | null,
    escrowEncPrivKey?: string | null
  ) =>
    request(
      '/auth/claim',
      {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          encPrivKey: encPrivKey ?? undefined,
          pubKey: pubKey ?? undefined,
          escrowEncPrivKey: escrowEncPrivKey ?? undefined
        })
      },
      token
    ),

  // Оба ответа могут принести renewedToken — продление сессии (см. sessionToken.ts)
  me: (token: string) =>
    request('/auth/me', {}, token).then((data) => {
      adoptRenewedToken(token, data?.renewedToken)
      return data
    }),

  // Свежий медиа-токен для /uploads/ (см. setMediaToken) — обновляется в фоне
  mediaToken: (token: string) =>
    request('/auth/media-token', {}, token).then((data) => {
      adoptRenewedToken(token, data?.renewedToken)
      return data
    }),

  changePassword: (
    currentPassword: string,
    newPassword: string,
    token: string,
    encPrivKey?: string | null,
    pubKey?: string | null,
    escrowEncPrivKey?: string | null,
    // Явное согласие на смену пары ключей. Сервер без него ротацию для аккаунта
    // с перепиской не выполняет — гвард стоит там, а не здесь.
    confirmKeyLoss?: boolean,
    // Обёртка Master Key под новым паролём — едет той же операцией, что и passwordHash.
    umkPassword?: string | null
  ) =>
    request(
      '/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          encPrivKey: encPrivKey ?? undefined,
          pubKey: pubKey ?? undefined,
          escrowEncPrivKey: escrowEncPrivKey ?? undefined,
          confirmKeyLoss: confirmKeyLoss || undefined,
          umkPassword: umkPassword ?? undefined
        })
      },
      token
    ),

  // Удалить свой аккаунт (с подтверждением паролем)
  deleteAccount: (password: string, token: string) =>
    request('/auth/delete', { method: 'POST', body: JSON.stringify({ password }) }, token),

  // --- Активные входы (устройства) ---
  getSessions: (token: string) => request('/auth/sessions', {}, token),
  logout: (token: string) => request('/auth/logout', { method: 'POST', body: JSON.stringify({}) }, token),
  revokeSession: (id: string, token: string) => request(`/auth/sessions/${id}`, { method: 'DELETE' }, token),
  revokeOtherSessions: (token: string) => request('/auth/sessions/revoke-others', { method: 'POST' }, token),

  changeDisplayName: (displayName: string, token: string) =>
    request('/auth/display-name', { method: 'POST', body: JSON.stringify({ displayName }) }, token),

  // Установить (url из /uploads) или убрать (null) аватарку
  setAvatar: (url: string | null, token: string) =>
    request('/auth/avatar', { method: 'POST', body: JSON.stringify({ url }) }, token),

  // Частичное обновление настроек push-уведомлений (можно передать один или несколько тогглов)
  updateNotificationPrefs: (
    data: { notifyDm?: boolean; notifyMention?: boolean; notifyCall?: boolean; notifyEvent?: boolean; dndEnabled?: boolean },
    token: string
  ) => request('/auth/notification-prefs', { method: 'POST', body: JSON.stringify(data) }, token),

  // Загрузка файла-вложения. Content-Type НЕ ставим вручную — браузер сам пропишет
  // multipart-границу. Возвращает { url, name, type, size }.
  uploadFile: async (file: File, token: string) => {
    const form = new FormData()
    form.append('file', file)
    let res: Response
    try {
      res = await fetchWithBaseFallback('/upload', (signal) => ({
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken(token)}` },
        body: form,
        signal,
      }))
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Сервер слишком долго принимает файл', { cause: err })
      }
      throw new Error('Не удалось загрузить файл на сервер', { cause: err })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`)
    return data as { url: string; name: string; type: string; size: number }
  },

  getServers: (token: string, signal?: AbortSignal) => request('/servers', { signal }, token),

  searchContent: (q: string, token: string) => request(`/search?q=${encodeURIComponent(q)}`, {}, token),

  // Глобальный поиск: люди и открытые сообщества всего сервера (GET /search/global)
  searchGlobal: (q: string, token: string) =>
    request(`/search/global?q=${encodeURIComponent(q)}`, {}, token) as Promise<{ users: GlobalUserHit[]; servers: GlobalServerHit[] }>,

  changeBio: (bio: string, token: string) =>
    request('/auth/bio', { method: 'POST', body: JSON.stringify({ bio }) }, token),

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

  // Вступить в ОТКРЫТОЕ сообщество в один клик (из глобального поиска). Закрытое
  // вернёт 403 — у него вход только по коду (joinByCode).
  joinOpenServer: (serverId: string, token: string) =>
    request(`/servers/${serverId}/join`, { method: 'POST', body: JSON.stringify({}) }, token) as Promise<{ server: Server }>,

  // --- Экран первого входа ---
  // Официальное сообщество и приветственный чат; community: null — админ ничего не отметил
  welcome: (token: string) => request('/welcome', {}, token) as Promise<{ community: WelcomeCommunity | null }>,
  // Вступление в официальное сообщество без приглашения
  joinWelcomeCommunity: (token: string) =>
    request('/welcome/join', { method: 'POST', body: JSON.stringify({}) }, token) as Promise<{ server: Server }>,

  completeWelcome: (token: string) =>
    request('/welcome/complete', { method: 'POST', body: JSON.stringify({}) }, token) as Promise<{ welcomeCompletedAt: string }>,

  // Назначить роль участнику сообщества (администратор/модератор/участник)
  setMemberRole: (serverId: string, userId: string, role: 'admin' | 'moderator' | 'member', token: string) =>
    request(`/servers/${serverId}/members/${userId}/role`, { method: 'POST', body: JSON.stringify({ role }) }, token),

  mediaSession: (room: string, token: string) =>
    request(`/media/session?room=${encodeURIComponent(room)}`, {}, token),

  deleteServer: (serverId: string, token: string) =>
    request(`/servers/${serverId}`, { method: 'DELETE' }, token),

  updateServer: (serverId: string, data: { name?: string; description?: string | null; avatarUrl?: string | null; bannerUrl?: string | null; bannerFit?: 'contain' | 'cover' | 'stretch'; onboardingEnabled?: boolean; isDiscoverable?: boolean; rules?: string | null }, token: string) =>
    request(`/servers/${serverId}`, { method: 'PATCH', body: JSON.stringify(data) }, token),
  transferServerOwner: (serverId: string, newOwnerId: string, token: string) =>
    request(`/servers/${serverId}/transfer-owner`, { method: 'POST', body: JSON.stringify({ newOwnerId }) }, token),
  listServerMembers: (
    serverId: string,
    token: string,
    params: { limit?: number; cursor?: string; search?: string } = {},
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams()
    if (params.limit) query.set('limit', String(params.limit))
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.search) query.set('search', params.search)
    return request(`/servers/${serverId}/members${query.size ? `?${query}` : ''}`, { signal }, token)
  },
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

  getLinkPreview: (url: string, token: string, signal?: AbortSignal) =>
    request(`/og-preview?url=${encodeURIComponent(url)}`, { signal }, token),

  // Поиск гифок или стикеров (серверный прокси к Klipy). Пустой q — трендовые.
  searchGifs: (q: string, page: number, token: string, kind: 'gifs' | 'stickers' = 'gifs') =>
    request(`/gifs?q=${encodeURIComponent(q)}&page=${page}&kind=${kind}`, {}, token) as Promise<{
      items: { id: string; title: string; url: string; preview: string; width: number; height: number }[]
      hasNext: boolean
    }>,

  // --- Администрирование (доступно только админу) ---
  adminListUsers: (
    token: string,
    params: { limit?: number; offset?: number; search?: string; keyless?: boolean } = {},
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams()
    if (params.limit) query.set('limit', String(params.limit))
    if (params.offset) query.set('offset', String(params.offset))
    if (params.search) query.set('search', params.search)
    if (params.keyless) query.set('keyless', '1')
    return request(`/admin/users${query.size ? `?${query}` : ''}`, { signal }, token)
  },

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
  // confirmHistoryLoss — обход отказа «у пользователя нет ни одной копии ключа».
  // Сервер без него такой сброс не выполняет: он почти гарантированно стоит человеку
  // всей личной переписки.
  adminResetPassword: (
    userId: string,
    temporaryPassword: string,
    token: string,
    confirmHistoryLoss?: boolean
  ) =>
    request(
      `/admin/users/${userId}/reset-password`,
      { method: 'POST', body: JSON.stringify({ temporaryPassword, confirmHistoryLoss: confirmHistoryLoss || undefined }) },
      token
    ),
  // Вернуть пользователю прежний ключ переписки после сброса: администратор
  // расшифровал эскроу-копию у себя в браузере и перешифровал её временным паролем.
  // keyRestoreToken привязывает возврат к КОНКРЕТНОМУ сбросу: если пароль успели
  // сбросить заново, сервер откажет, а не запрёт ключ под уже мёртвым паролем.
  adminRestoreKey: (userId: string, encPrivKey: string, token: string, keyRestoreToken?: string) =>
    request(
      `/admin/users/${userId}/restore-key`,
      { method: 'POST', body: JSON.stringify({ encPrivKey, keyRestoreToken }) },
      token
    ),
  // Эскроу-копия ключа отдельно от сброса — исходник для выдачи кода восстановления.
  adminKeyBackup: (userId: string, token: string) =>
    request(`/admin/users/${userId}/key-backup`, {}, token) as Promise<{
      escrowEncPrivKey: string | null
      hasKeyPair: boolean
      hasOwnRecoveryCode: boolean
      adminRecoveryIssuedAt: string | null
      // Заранее выпущенный код, запечатанный на ключ администратора: открывается
      // только в его браузере, сервер открытого кода никогда не видел
      adminRecoveryCodeSealed: string | null
      // Архивные пары с эскроу-копией: переписка, зашифрованная до смены ключа
      retired: {
        id: string
        escrowEncPrivKey: string
        retiredAt: string
        alreadyIssued: boolean
        adminRecoveryCodeSealed: string | null
      }[]
    }>,
  // Выдать одноразовый код восстановления: обёртку сделал браузер администратора.
  // retiredKeyId — код для архивной пары вместо текущей.
  // adminRecoveryCodeSealed едет обязательно: запечатанная копия ровно того кода,
  // которым закрыта обёртка. Иначе админка продолжит показывать прежний код как
  // рабочий, хотя открывает он уже ничего.
  adminIssueRecovery: (
    userId: string,
    recoveryEncPrivKey: string,
    adminRecoveryCodeSealed: string,
    token: string,
    retiredKeyId?: string,
    // Отпечаток кода: по нему человек войдёт через «Забыли пароль?». Для АРХИВНОЙ пары
    // не шлём — тот код открывает старую переписку, но пропуском в аккаунт не служит.
    recoveryVerifier?: string
  ) =>
    request(
      `/admin/users/${userId}/issue-recovery`,
      {
        method: 'POST',
        body: JSON.stringify({
          recoveryEncPrivKey,
          adminRecoveryCodeSealed,
          retiredKeyId,
          ...(retiredKeyId ? {} : { recoveryVerifier })
        })
      },
      token
    ),
  adminAuditLog: (token: string) => request('/admin/audit', {}, token),
  adminStats: (token: string) => request('/admin/stats', {}, token),
  // Все сообщества платформы и отметка «официальное» (вкладка «Сообщества» в админке)
  adminListServers: (token: string) =>
    request('/admin/servers', {}, token) as Promise<{ servers: AdminServer[] }>,
  adminSetServerOfficial: (serverId: string, isOfficial: boolean, token: string) =>
    request(`/admin/servers/${serverId}/official`, { method: 'POST', body: JSON.stringify({ isOfficial }) }, token),
  // Живые показатели сервера (CPU/ОЗУ/диск/онлайн) — карточка «Сервер» дашборда
  adminSystem: (token: string) => request('/admin/system', {}, token),

  // Что за сборка крутится на сервере — для раздела «О приложении» в настройках
  serverVersion: (token: string) =>
    request('/version', {}, token) as Promise<{ version: string; commit: string | null; startedAt: string }>,

  // --- Объявления «что нового» ---
  listAnnouncements: (token: string, signal?: AbortSignal) => request('/announcements', { signal }, token),
  markAnnouncementsSeen: (token: string) => request('/announcements/seen', { method: 'POST', body: JSON.stringify({}) }, token),
  adminCreateAnnouncement: (title: string, body: string, token: string) =>
    request('/admin/announcements', { method: 'POST', body: JSON.stringify({ title, body }) }, token),
  adminDeleteAnnouncement: (id: string, token: string) =>
    request(`/admin/announcements/${id}`, { method: 'DELETE' }, token),

  // --- Оповещения безопасности (вход в аккаунт) ---
  listSecurityAlerts: (token: string, signal?: AbortSignal) => request('/security-alerts', { signal }, token),
  markSecurityAlertsSeen: (token: string) =>
    request('/security-alerts/seen', { method: 'POST', body: JSON.stringify({}) }, token),

  // --- Избранное (друзья/сообщества) ---
  getFavorites: (token: string, signal?: AbortSignal) => request('/favorites', { signal }, token),
  addFavorite: (targetId: string, token: string) =>
    request(`/favorites/${targetId}`, { method: 'POST', body: JSON.stringify({}) }, token),
  removeFavorite: (targetId: string, token: string) =>
    request(`/favorites/${targetId}`, { method: 'DELETE' }, token),

  // --- Ключи E2EE лички ---
  keysMe: (token: string) => request('/keys/me', {}, token),
  keysInit: (pubKey: string, encPrivKey: string, token: string, currentPassword: string) =>
    request('/keys/init', { method: 'POST', body: JSON.stringify({ pubKey, encPrivKey, currentPassword }) }, token),
  // Резервные копии приватного ключа (эскроу и/или код восстановления)
  keysBackups: (
    backups: {
      escrowEncPrivKey?: string
      recoveryEncPrivKey?: string
      // Отпечаток собственного кода: по нему сервер пускает забывшего пароль
      // (см. deriveRecoveryVerifier). Ходит только вместе с recoveryEncPrivKey.
      recoveryVerifier?: string
      // Тот же код восстановления оборачивает и Master Key. Сервер меняет эту
      // обёртку в одной транзакции с recoveryEncPrivKey, поэтому старый код
      // перестаёт открывать и приватный ключ, и Master Key.
      recoveryMasterWrapper?: string
      adminRecoveryEncPrivKey?: string
      adminRecoveryCodeSealed?: string
    },
    token: string,
    currentPassword: string
  ) => request('/keys/backups', { method: 'POST', body: JSON.stringify({ ...backups, currentPassword }) }, token),
  // Секретные чаты: отдельная пара ключей и бэкап Secret Master Key. Escrow-полей
  // здесь нет намеренно: сервер не должен получать обёртку, которую сможет открыть.
  keysSecret: (token: string) =>
    request('/keys/secret', {}, token) as Promise<{
      pubKey: string | null
      encPrivKey: string | null
      keyVersion: number
      backup: { salt: string; iv: string; ciphertext: string; updatedAt: string } | null
    }>,
  keysSecretInit: (
    pubKey: string,
    encPrivKey: string,
    backup: { salt: string; iv: string; ciphertext: string; verifier: string },
    token: string,
    currentPassword: string
  ) =>
    request(
      '/keys/secret',
      { method: 'POST', body: JSON.stringify({ pubKey, encPrivKey, backup, currentPassword }) },
      token
    ) as Promise<{ ok: boolean; keyVersion: number }>,
  keysSecretBackup: (
    backup: { salt: string; iv: string; ciphertext: string; verifier: string },
    token: string
  ) => request('/keys/secret/backup', { method: 'PUT', body: JSON.stringify(backup) }, token),
  // Отставные пары — всё, чем ещё можно открыть переписку до ротации ключа
  keysRetired: (token: string) =>
    request('/keys/retired', {}, token) as Promise<{
      retired: {
        id: string
        pubKey: string
        encPrivKey: string
        recoveryEncPrivKey: string | null
        adminRecoveryEncPrivKey: string | null
        retiredAt: string
      }[]
    }>,
  // Master Key: обёртки и ключ переписки под ним
  keysMaster: (token: string) =>
    request('/keys/master', {}, token) as Promise<{
      mkEncPrivKey: string | null
      mkVersion: number
      pubKey: string | null
      wrappers: { kind: string; ciphertext: string }[]
      hasEscrowWrapper: boolean
    }>,
  keysMasterSave: (
    payload: {
      mkEncPrivKey?: string
      // Snapshot версии из GET /keys/master: сервер применит запись только если
      // другой клиент не изменил Master Key между чтением и сохранением.
      expectedMkVersion: number
      wrappers: { kind: string; ciphertext: string; sealedSecret?: string }[]
      // Master Key пересобран заново: прежние обёртки закрывают уже мёртвый ключ,
      // и сервер обязан снести их в той же транзакции.
      reset?: boolean
    },
    token: string,
    currentPassword: string
  ) => request('/keys/master', { method: 'POST', body: JSON.stringify({ ...payload, currentPassword }) }, token),
  keysRewrap: (encPrivKey: string, token: string, currentPassword: string) =>
    request('/keys/rewrap', { method: 'POST', body: JSON.stringify({ encPrivKey, currentPassword }) }, token),
  keysOf: (userId: string, token: string) => request(`/keys/${userId}`, {}, token),

  // --- Блокировки ---
  listBlocks: (token: string, signal?: AbortSignal) => request('/blocks', { signal }, token),
  blockUser: (userId: string, token: string) =>
    request(`/blocks/${userId}`, { method: 'POST', body: JSON.stringify({}) }, token),
  unblockUser: (userId: string, token: string) =>
    request(`/blocks/${userId}`, { method: 'DELETE' }, token),

  // --- Жалобы (модерация UGC) ---
  report: (targetType: string, targetId: string, reason: string, token: string) =>
    request('/reports', { method: 'POST', body: JSON.stringify({ targetType, targetId, reason }) }, token),

  // --- Друзья ---
  listFriends: (token: string, signal?: AbortSignal) => request('/friends', { signal }, token),
  listFriendRequests: (token: string, signal?: AbortSignal) => request('/friends/requests', { signal }, token),
  sendFriendRequest: (username: string, token: string) =>
    request('/friends/requests', { method: 'POST', body: JSON.stringify({ username }) }, token),
  acceptFriendRequest: (id: string, token: string) =>
    request(`/friends/requests/${id}/accept`, { method: 'POST', body: JSON.stringify({}) }, token),
  declineFriendRequest: (id: string, token: string) =>
    request(`/friends/requests/${id}`, { method: 'DELETE' }, token),
  removeFriend: (userId: string, token: string) =>
    request(`/friends/${userId}`, { method: 'DELETE' }, token),

  // Персональные ники для друзей (видны только мне)
  getNicknames: (token: string, signal?: AbortSignal) => request('/friends/nicknames', { signal }, token),
  setNickname: (userId: string, nickname: string, token: string) =>
    request('/friends/nickname', { method: 'POST', body: JSON.stringify({ userId, nickname }) }, token),

  // --- Личные сообщения ---
  listConversations: (token: string, signal?: AbortSignal) => request('/dm', { signal }, token),
  deleteDmConversation: (userId: string, token: string, thread?: 'main' | 'secret') =>
    request(`/dm/${userId}${thread ? `?thread=${thread}` : ''}`, { method: 'DELETE' }, token),
  getDmMessages: (
    userId: string,
    token: string,
    before?: string,
    limit = 50,
    thread: 'main' | 'secret' = 'main',
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ limit: String(limit), thread })
    if (before) params.set('before', before)
    return request(`/dm/${userId}/messages?${params}`, { signal }, token)
  },
  getCommonServers: (userId: string, token: string, signal?: AbortSignal) =>
    request(`/dm/${userId}/common-servers`, { signal }, token),
  getPinnedDms: (userId: string, token: string, thread: 'main' | 'secret' = 'main', signal?: AbortSignal) =>
    request(`/dm/${userId}/pinned?thread=${thread}`, { signal }, token),
  togglePinDm: (messageId: string, token: string) =>
    request(`/dm/messages/${messageId}/pin`, { method: 'POST', body: JSON.stringify({}) }, token),

  // --- Малые групповые диалоги ---
  listGroupDms: (token: string, signal?: AbortSignal) => request('/group-dms', { signal }, token),
  createGroupDm: (name: string, memberIds: string[], token: string) =>
    request('/group-dms', { method: 'POST', body: JSON.stringify({ name, memberIds }) }, token),
  getGroupDmMessages: (
    groupId: string,
    token: string,
    before?: string,
    limit = 50,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (before) params.set('before', before)
    return request(`/group-dms/${groupId}/messages?${params}`, { signal }, token)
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
    request(
      '/push/register',
      { method: 'POST', body: JSON.stringify({ token, platform: 'android-actions-v1' }) },
      authToken,
    ),
  unregisterPush: (token: string, authToken: string) =>
    request('/push/unregister', { method: 'POST', body: JSON.stringify({ token }) }, authToken),

  // Уведомления браузера выключены (см. lib/webPush) — осталась только отписка,
  // чтобы убрать подписки, созданные до этого решения.
  unsubscribeWebPush: (endpoint: string, authToken: string) =>
    request('/push/web/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }, authToken),

  // --- Форум (обсуждения / посты / реакции) ---
  listDiscussions: (serverId: string, token: string, signal?: AbortSignal) =>
    request(`/servers/${serverId}/discussions`, { signal }, token),
  // Лента последних обсуждений по всем сообществам + счётчики тем одним запросом.
  recentDiscussions: (token: string, limit = 20, signal?: AbortSignal) =>
    request(`/discussions/recent?limit=${limit}`, { signal }, token),
  createDiscussion: (
    serverId: string,
    data: { title: string; content?: string; tags?: string[] },
    token: string
  ) => request(`/servers/${serverId}/discussions`, { method: 'POST', body: JSON.stringify(data) }, token),
  getDiscussion: (id: string, token: string, page?: { limit: number; after?: string; before?: string; start?: string; latest?: boolean }) => {
    const query = new URLSearchParams()
    if (page) for (const [key, value] of Object.entries(page)) if (value !== undefined) query.set(key, String(value))
    return request(`/discussions/${id}${query.size ? `?${query}` : ''}`, {}, token)
  },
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

  // Вебхуки сообщества (Bot API). Токен возвращается только при создании.
  listWebhooks: (serverId: string, token: string) =>
    request(`/servers/${serverId}/webhooks`, {}, token),
  createWebhook: (
    serverId: string,
    token: string,
    data: { name: string; discussionId: string; avatarUrl?: string | null }
  ) => request(`/servers/${serverId}/webhooks`, { method: 'POST', body: JSON.stringify(data) }, token),
  revokeWebhook: (serverId: string, webhookId: string, token: string) =>
    request(`/servers/${serverId}/webhooks/${webhookId}`, { method: 'DELETE' }, token),
  updateWebhook: (
    serverId: string,
    webhookId: string,
    token: string,
    data: { name?: string; avatarUrl?: string | null; discussionId?: string; serverId?: string }
  ) =>
    request(`/servers/${serverId}/webhooks/${webhookId}`, { method: 'PATCH', body: JSON.stringify(data) }, token),
  deletePost: (id: string, token: string) => request(`/posts/${id}`, { method: 'DELETE' }, token),
  editPost: (id: string, content: string, token: string) =>
    request(`/posts/${id}`, { method: 'PATCH', body: JSON.stringify({ content }) }, token),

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

  // Что за приглашение, без вступления — для карточки приглашения в переписке
  invitePreview: (code: string, token: string) => request(`/invites/${encodeURIComponent(code)}`, {}, token),

  // --- Непрочитанное ---
  getUnread: (token: string, signal?: AbortSignal) => request('/unread', { signal }, token),
  markRead: (kind: 'dm' | 'dm_secret' | 'discussion', refId: string, token: string) =>
    request('/read', { method: 'POST', body: JSON.stringify({ kind, refId }) }, token)
}
