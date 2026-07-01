import { RoomServiceClient } from 'livekit-server-sdk'

const LIVEKIT_URL = process.env.LIVEKIT_URL ?? ''
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY ?? ''
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET ?? ''

const roomService = LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET
  ? new RoomServiceClient(LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { requestTimeout: 5 })
  : null

const revokeTokenTs = () => BigInt(Math.floor(Date.now() / 1000) + 1)

export async function deleteLivekitRoom(room: string): Promise<void> {
  if (!roomService) return
  try {
    const participants = await roomService.listParticipants(room)
    await Promise.allSettled(
      participants.map((participant) =>
        roomService.removeParticipant(room, participant.identity, { revokeTokenTs: revokeTokenTs() })
      )
    )
    await roomService.deleteRoom(room)
  } catch (error) {
    console.warn(`LiveKit: не удалось закрыть комнату ${room}:`, error)
  }
}

export async function removeUserFromLivekitRoom(
  room: string,
  userId: string,
  username?: string
): Promise<void> {
  if (!roomService) return
  const identityPrefix = username ? `${username}__` : ''
  try {
    const participants = await roomService.listParticipants(room)
    await Promise.allSettled(
      participants
        .filter((participant) => {
          try {
            const metadata = JSON.parse(participant.metadata || '{}') as { userId?: string }
            if (metadata.userId === userId) return true
          } catch {
            // Старые подключения могли иметь некорректные metadata.
          }
          return !!identityPrefix && participant.identity.startsWith(identityPrefix)
        })
        .map((participant) =>
          roomService.removeParticipant(room, participant.identity, { revokeTokenTs: revokeTokenTs() })
        )
    )
  } catch {
    // Комнаты без активных участников могут уже не существовать.
  }
}

export async function removeUserFromLivekitRooms(
  userId: string,
  username: string | undefined,
  serverId: string,
  channelIds: string[]
): Promise<void> {
  if (!roomService) return
  const rooms = [...channelIds, `spatial:${serverId}`]
  const identityPrefix = username ? `${username}__` : ''

  await Promise.all(
    rooms.map(async (room) => {
      try {
        const participants = await roomService.listParticipants(room)
        await Promise.allSettled(
          participants
            .filter((participant) => {
              try {
                const metadata = JSON.parse(participant.metadata || '{}') as { userId?: string }
                if (metadata.userId === userId) return true
              } catch {
                // Старые подключения могли иметь метаданные без userId или некорректный JSON.
              }
              return !!identityPrefix && participant.identity.startsWith(identityPrefix)
            })
            .map((participant) =>
              roomService.removeParticipant(room, participant.identity, { revokeTokenTs: revokeTokenTs() })
            )
        )
      } catch {
        // Неактивная LiveKit-комната обычно ещё не существует — это штатный случай.
      }
    })
  )
}
