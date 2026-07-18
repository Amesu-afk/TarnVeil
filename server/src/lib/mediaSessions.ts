import { createHash, createHmac, randomUUID } from 'crypto'
import jwt from 'jsonwebtoken'
import { AccessToken } from 'livekit-server-sdk'
import type { ActiveUser } from './requireActiveUser'
import type { MediaProfile } from './mediaAccess'

export type MediaBackend = 'livekit' | 'tarnmedia'

export function configuredMediaBackend(): MediaBackend {
  const backend = (process.env.MEDIA_BACKEND ?? 'livekit').trim().toLowerCase()
  if (backend === 'livekit' || backend === 'tarnmedia') return backend
  throw new Error(`MEDIA_BACKEND must be livekit or tarnmedia, got ${backend}`)
}

function rolloutPercent(): number {
  const raw = (process.env.TARNMEDIA_ROLLOUT_PERCENT ?? '0').trim()
  const percent = Number(raw)
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new Error(`TARNMEDIA_ROLLOUT_PERCENT must be an integer from 0 to 100, got ${raw}`)
  }
  return percent
}

function rolloutRooms(): Set<string> {
  return new Set(
    (process.env.TARNMEDIA_ROLLOUT_ROOMS ?? '')
      .split(',')
      .map((room) => room.trim())
      .filter(Boolean)
  )
}

export function mediaBackendForRoom(room: string): MediaBackend {
  if (configuredMediaBackend() === 'tarnmedia') return 'tarnmedia'
  if (rolloutRooms().has(room)) return 'tarnmedia'

  const percent = rolloutPercent()
  if (percent === 0) return 'livekit'
  if (percent === 100) return 'tarnmedia'
  // Stable room-level bucketing is important: every participant in a room must
  // be assigned to the same SFU, even when they request a session at different times.
  const bucket = createHash('sha256').update(room).digest().readUInt32BE(0) % 100
  return bucket < percent ? 'tarnmedia' : 'livekit'
}

export async function createLiveKitSession(room: string, user: ActiveUser, profile: MediaProfile) {
  const url = process.env.LIVEKIT_URL ?? ''
  const apiKey = process.env.LIVEKIT_API_KEY ?? ''
  const apiSecret = process.env.LIVEKIT_API_SECRET ?? ''
  if (!url || !apiKey || !apiSecret) throw new Error('LiveKit не настроен на сервере')

  const identity = `${user.userId}__${randomUUID()}`
  const accessToken = new AccessToken(apiKey, apiSecret, {
    identity,
    name: user.username,
    ttl: '15m',
    metadata: JSON.stringify({
      userId: user.userId,
      username: user.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
    }),
  })
  accessToken.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true })
  return { backend: 'livekit' as const, token: await accessToken.toJwt(), url }
}

export function createTarnMediaSession(room: string, user: ActiveUser, profile: MediaProfile) {
  const secret = process.env.TARNMEDIA_JWT_SECRET?.trim() ?? ''
  const url = process.env.TARNMEDIA_PUBLIC_URL?.trim() ?? ''
  if (secret.length < 32) throw new Error('TARNMEDIA_JWT_SECRET должен содержать минимум 32 символа')
  if (!validSignalingURL(url)) throw new Error('TARNMEDIA_PUBLIC_URL не настроен или небезопасен')

  const participantId = `${user.userId}__${randomUUID()}`
  const issuedAtMs = Date.now()
  const token = jwt.sign({
    room,
    participantId,
    userId: user.userId,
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
    iceServers: createClientIceServers(user.userId),
  }
}

function createClientIceServers(userId: string) {
  const urls = (process.env.TARNMEDIA_TURN_URLS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (urls.length === 0) return []
  if (urls.length > 8 || urls.some((value) => !/^(?:stun|stuns|turn|turns):[^\s]+$/i.test(value))) {
    throw new Error('TARNMEDIA_TURN_URLS contains an invalid ICE server URL')
  }

  const secret = process.env.TARNMEDIA_TURN_SECRET?.trim() ?? ''
  if (secret.length < 32) {
    throw new Error('TARNMEDIA_TURN_SECRET must contain at least 32 characters when TURN is enabled')
  }
  // coturn REST credentials: the expiry timestamp is part of the username and
  // the password is HMAC-SHA1(shared-secret, username). Nothing permanent is
  // exposed to the client, and an intercepted credential expires automatically.
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60
  const username = `${expiresAt}:${userId}`
  const credential = createHmac('sha1', secret).update(username).digest('base64')
  return [{ urls, username, credential, credentialType: 'password' as const }]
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
