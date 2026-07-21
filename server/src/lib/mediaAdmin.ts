import {
  deleteTarnMediaRoom,
  removeUserFromTarnMediaRoom,
  removeUserFromTarnMediaRooms,
} from './tarnmediaAdmin'

export async function deleteMediaRoom(room: string): Promise<void> {
  await deleteTarnMediaRoom(room)
}

export async function removeUserFromMediaRoom(room: string, userId: string, _username?: string): Promise<void> {
  await removeUserFromTarnMediaRoom(room, userId)
}

export async function removeUserFromMediaRooms(
  userId: string,
  _username: string | undefined,
  serverId: string,
  channelIds: string[]
): Promise<void> {
  await removeUserFromTarnMediaRooms(userId, serverId, channelIds)
}
