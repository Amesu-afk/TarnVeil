type TarnMediaControlCommand =
  | { action: 'closeRoom'; room: string; revokedBeforeMs: number }
  | { action: 'evictUser'; room: string; userId: string; revokedBeforeMs: number }
  | { action: 'revokeUser'; userId: string; revokedBeforeMs: number; sessionVersion?: number }
  | { action: 'revokeSession'; userId: string; sessionId: string; revokedBeforeMs: number }

function controlConfiguration(): { url: string; secret: string } | null {
  const secret = process.env.TARNMEDIA_CONTROL_SECRET?.trim() ?? ''
  if (!secret) return null
  if (secret.length < 32) {
    console.warn('TarnMedia control is disabled: TARNMEDIA_CONTROL_SECRET is too short')
    return null
  }
  const rawURL = process.env.TARNMEDIA_CONTROL_URL?.trim() || 'http://127.0.0.1:8089'
  try {
    const url = new URL(rawURL)
    const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === 'localhost')
    if (!local && url.protocol !== 'https:') throw new Error('control URL must use loopback HTTP or HTTPS')
    return { url: url.toString().replace(/\/$/, ''), secret }
  } catch (error) {
    console.warn('TarnMedia control is disabled: invalid TARNMEDIA_CONTROL_URL', error)
    return null
  }
}

async function sendControl(command: TarnMediaControlCommand, required = false): Promise<boolean> {
  const config = controlConfiguration()
  if (!config) {
    if (required) throw new Error('TarnMedia control is not configured')
    return false
  }
  try {
    const response = await fetch(`${config.url}/v1/control`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return true
  } catch (error) {
    const target = 'room' in command ? command.room : command.userId
    console.warn(`TarnMedia: control command ${command.action} failed for ${target}:`, error)
    if (required) throw error
    return false
  }
}

let roomLimitCache: { key: string; until: number; value: Promise<number> } | undefined

export function mediaRoomParticipantLimit(): Promise<number> {
  const config = controlConfiguration()
  const configured = Number(process.env.TARNMEDIA_MAX_PEERS_PER_ROOM ?? 25)
  const fallback = Number.isInteger(configured) && configured >= 2 && configured <= 100 ? configured : 25
  const key = `${config?.url ?? ''}:${config?.secret ?? ''}:${fallback}`
  if (roomLimitCache?.key === key && roomLimitCache.until > Date.now()) return roomLimitCache.value
  const value = (async () => {
    if (!config) return fallback
    try {
      const response = await fetch(`${config.url}/v1/capabilities`, {
        headers: { authorization: `Bearer ${config.secret}` },
        signal: AbortSignal.timeout(1000),
      })
      if (!response.ok) return fallback
      const data = await response.json() as { maxPeersPerRoom?: number }
      const limit = data.maxPeersPerRoom
      return typeof limit === 'number' && Number.isInteger(limit) && limit >= 2 && limit <= 100 ? limit : fallback
    } catch { return fallback }
  })()
  roomLimitCache = { key, until: Date.now() + 10000, value }
  return value
}

export async function deleteTarnMediaRoom(room: string): Promise<void> {
  await sendControl({ action: 'closeRoom', room, revokedBeforeMs: Date.now() })
}

export async function removeUserFromTarnMediaRoom(room: string, userId: string): Promise<void> {
  await sendControl({ action: 'evictUser', room, userId, revokedBeforeMs: Date.now() })
}

export async function removeUserFromTarnMediaRooms(
  userId: string,
  serverId: string,
  channelIds: string[]
): Promise<void> {
  await Promise.all([...channelIds, `spatial:${serverId}`].map((room) => removeUserFromTarnMediaRoom(room, userId)))
}

export async function revokeTarnMediaSession(userId: string, sessionId: string): Promise<void> {
  await sendControl({ action: 'revokeSession', userId, sessionId, revokedBeforeMs: Date.now() }, true)
}

/**
 * Revokes all current and still-valid TarnMedia credentials for a user. Unlike
 * room eviction this is used for global bans and password changes, where we
 * cannot know every DM/call room that user may currently occupy.
 */
export async function revokeTarnMediaUser(userId: string, activeSessionVersion?: number): Promise<void> {
  const command: TarnMediaControlCommand = {
    action: 'revokeUser',
    userId,
    revokedBeforeMs: Date.now(),
    ...(activeSessionVersion === undefined ? {} : { sessionVersion: activeSessionVersion })
  }
  await sendControl(command, true)
}
