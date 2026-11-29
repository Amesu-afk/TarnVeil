import { createHmac, randomUUID } from 'crypto'
import jwt from 'jsonwebtoken'
import type { ActiveUser } from './requireActiveUser'
import type { MediaProfile } from './mediaAccess'

export function createTarnMediaSession(room: string, user: ActiveUser, profile: MediaProfile) {
  const secret = process.env.TARNMEDIA_JWT_SECRET?.trim() ?? ''
  const url = process.env.TARNMEDIA_PUBLIC_URL?.trim() ?? ''
  const controlSecret = process.env.TARNMEDIA_CONTROL_SECRET?.trim() ?? ''
  if (secret.length < 32) throw new Error('TARNMEDIA_JWT_SECRET должен содержать минимум 32 символа')
  if (!validSignalingURL(url)) throw new Error('TARNMEDIA_PUBLIC_URL не настроен или небезопасен')
  // TarnMedia asks the API to validate this version during the WebSocket
  // handshake. Do not issue a media token when that fail-closed path cannot
  // authenticate the SFU first.
  if (controlSecret.length < 32) throw new Error('TARNMEDIA_CONTROL_SECRET должен содержать минимум 32 символа')
  if (!user.sessionId) throw new Error('Медиа-сессия требует активной сессии устройства')

  const participantId = `${user.userId}__${randomUUID()}`
  const issuedAtMs = Date.now()
  const token = jwt.sign({
    room,
    participantId,
    userId: user.userId,
    sessionId: user.sessionId,
    sessionVersion: user.sessionVersion,
    username: user.username,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl ?? undefined,
    issuedAtMs,
  }, secret, {
    algorithm: 'HS256',
    audience: 'tarnmedia',
    issuer: 'tarnveil-server',
    subject: user.userId,
    expiresIn: '5m',
    jwtid: randomUUID(),
  })
  return {
    backend: 'tarnmedia' as const,
    token,
    url,
    protocolVersion: 1,
    iceServers: createClientIceServers(user),
  }
}

interface ClientIceServer {
  urls: string[]
  username?: string
  credential?: string
  credentialType?: 'password'
}

function createClientIceServers(user: ActiveUser): ClientIceServer[] {
  const urls = (process.env.TARNMEDIA_TURN_URLS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (urls.length === 0) return []
  if (urls.length > 8 || urls.some((value) => !/^(?:stun|stuns|turn|turns):[^\s]+$/i.test(value))) {
    throw new Error('TARNMEDIA_TURN_URLS contains an invalid ICE server URL')
  }

  // STUN и TURN — разные роли, и в списке они должны быть раздельными.
  //
  // STUN спрашивает у клиента его публичный адрес. Это всё, что нужно, чтобы
  // соединение с SFU шло НАПРЯМУЮ (адрес SFU известен клиенту), минуя relay.
  // Прямой путь не зависит ни от TURN-протокола, ни от диапазона relay-портов
  // — а значит, он переживает сети, где режут именно TURN.
  //
  // TURN ещё и проксирует медиа, когда прямой путь невозможен. Логин и пароль
  // нужны только ему; STUN-серверу креденшелы не требуются, и отдельная запись
  // не даёт браузеру пытаться авторизоваться там, где авторизации нет.
  const turnUrls = urls.filter((value) => /^turns?:/i.test(value))
  const stunUrls = urls.filter((value) => /^stuns?:/i.test(value))

  const servers: ClientIceServer[] = []
  if (turnUrls.length > 0) {
    const secret = process.env.TARNMEDIA_TURN_SECRET?.trim() ?? ''
    if (secret.length < 32) {
      throw new Error('TARNMEDIA_TURN_SECRET must contain at least 32 characters when TURN is enabled')
    }
    // Coturn REST credentials remain short-lived and are scoped to the exact
    // device session for diagnostics. Coturn itself cannot revoke an already
    // issued HMAC credential, so the TTL is deliberately only five minutes.
    const expiresAt = Math.floor(Date.now() / 1000) + 5 * 60
    const username = `${expiresAt}:${user.userId}:${user.sessionVersion}:${user.sessionId}`
    const credential = createHmac('sha1', secret).update(username).digest('base64')
    servers.push({ urls: turnUrls, username, credential, credentialType: 'password' })
  }
  if (stunUrls.length > 0) servers.push({ urls: stunUrls })
  return servers
}

function validSignalingURL(value: string): boolean {
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'wss:') return true
    return process.env.NODE_ENV !== 'production'
      && parsed.protocol === 'ws:'
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  } catch {
    return false
  }
}
