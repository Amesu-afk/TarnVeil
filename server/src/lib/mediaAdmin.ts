import {
  deleteLivekitRoom,
  removeUserFromLivekitRoom,
  removeUserFromLivekitRooms,
} from './livekitAdmin'
import {
  deleteTarnMediaRoom,
  removeUserFromTarnMediaRoom,
  removeUserFromTarnMediaRooms,
} from './tarnmediaAdmin'

export async function deleteMediaRoom(room: string): Promise<void> {
  await Promise.all([deleteLivekitRoom(room), deleteTarnMediaRoom(room)])
}

export async function removeUserFromMediaRoom(room: string, userId: string, username?: string): Promise<void> {
  await Promise.all([
    removeUserFromLivekitRoom(room, userId, username),
    removeUserFromTarnMediaRoom(room, userId),
  ])
}

export async function removeUserFromMediaRooms(
  userId: string,
  username: string | undefined,
  serverId: string,
  channelIds: string[]
): Promise<void> {
  await Promise.all([
    removeUserFromLivekitRooms(userId, username, serverId, channelIds),
    removeUserFromTarnMediaRooms(userId, serverId, channelIds),
  ])
}
