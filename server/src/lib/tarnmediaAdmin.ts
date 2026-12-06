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

// Команды отзыва нельзя терять: SFU проверяет токен при входе и дальше верит
// уже подключенному пиру, поэтому пропущенный evict/revoke оставляет
// забаненного или разлогиненного участника в звонке. Недоставленные команды
// повторяются из очереди, пока SFU не подтвердит приём или не истечёт окно.
// Повтор безопасен: revokedBeforeMs фиксирует момент отзыва в самой команде,
// и токены, выданные позже, она не трогает.
const CONTROL_RETRY_INTERVAL_MS = 5_000
const CONTROL_RETRY_WINDOW_MS = 15 * 60 * 1000
const MAX_PENDING_CONTROL_COMMANDS = 512

interface PendingControlCommand {
  command: TarnMediaControlCommand
  expiresAt: number
}

const pendingControlCommands: PendingControlCommand[] = []
let pendingControlTimer: NodeJS.Timeout | null = null
let flushingPendingControl = false

function controlTarget(command: TarnMediaControlCommand): string {
  return 'room' in command ? command.room : command.userId
}

// Одна попытка доставки. null — SFU принял команду, Error — нет (причину
// вызывающий решает: вернуть наружу, залогировать или поставить в очередь).
async function deliverControlCommand(command: TarnMediaControlCommand): Promise<Error | null> {
  const config = controlConfiguration()
  if (!config) return new Error('TarnMedia control is not configured')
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
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

function enqueuePendingControl(command: TarnMediaControlCommand): void {
  if (pendingControlCommands.length >= MAX_PENDING_CONTROL_COMMANDS) {
    const dropped = pendingControlCommands.shift()
    console.warn(`TarnMedia: control retry queue full, dropping oldest command ${dropped?.command.action}`)
  }
  pendingControlCommands.push({ command, expiresAt: Date.now() + CONTROL_RETRY_WINDOW_MS })
  if (!pendingControlTimer) {
    pendingControlTimer = setInterval(() => { void flushPendingTarnMediaControl() }, CONTROL_RETRY_INTERVAL_MS)
    pendingControlTimer.unref?.()
  }
}

export async function flushPendingTarnMediaControl(): Promise<void> {
  if (flushingPendingControl || pendingControlCommands.length === 0) return
  flushingPendingControl = true
  try {
    const due = pendingControlCommands.splice(0, pendingControlCommands.length)
    for (const pending of due) {
      if (Date.now() > pending.expiresAt) {
        console.warn(`TarnMedia: giving up control command ${pending.command.action} for ${controlTarget(pending.command)} after the retry window`)
        continue
      }
      if (await deliverControlCommand(pending.command)) {
        pendingControlCommands.push(pending)
      }
    }
  } finally {
    flushingPendingControl = false
    if (pendingControlCommands.length === 0 && pendingControlTimer) {
      clearInterval(pendingControlTimer)
      pendingControlTimer = null
    }
  }
}

async function sendControl(command: TarnMediaControlCommand, required = false): Promise<boolean> {
  const error = await deliverControlCommand(command)
  if (!error) return true
  console.warn(`TarnMedia: control command ${command.action} failed for ${controlTarget(command)}, will retry:`, error)
  enqueuePendingControl(command)
  if (required) throw error
  return false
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
