import { randomUUID } from 'crypto'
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
  const token = jwt.sign({
    room,
    participantId,
    userId: user.userId,
    username: user.username,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl ?? undefined,
  }, secret, {
    algorithm: 'HS256',
    audience: 'tarnmedia',
    issuer: 'tarnveil-server',
    subject: user.userId,
    expiresIn: '5m',
    jwtid: randomUUID(),
  })
  return { backend: 'tarnmedia' as const, token, url, protocolVersion: 1 }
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
