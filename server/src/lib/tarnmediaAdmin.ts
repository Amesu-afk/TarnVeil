type TarnMediaControlCommand =
  | { action: 'closeRoom'; room: string; revokedBeforeMs: number }
  | { action: 'evictUser'; room: string; userId: string; revokedBeforeMs: number }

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

async function sendControl(command: TarnMediaControlCommand): Promise<void> {
  const config = controlConfiguration()
  if (!config) return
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
  } catch (error) {
    console.warn(`TarnMedia: control command ${command.action} failed for ${command.room}:`, error)
  }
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
