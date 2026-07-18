const rooms = new Map<string, Map<string, Set<string>>>()

export function grantMediaPresence(room: string, userId: string, socketId: string): void {
  let users = rooms.get(room)
  if (!users) {
    users = new Map()
    rooms.set(room, users)
  }
  let sockets = users.get(userId)
  if (!sockets) {
    sockets = new Set()
    users.set(userId, sockets)
  }
  sockets.add(socketId)
}

export function revokeMediaPresence(room: string, userId: string, socketId: string): void {
  const users = rooms.get(room)
  const sockets = users?.get(userId)
  if (!users || !sockets) return
  sockets.delete(socketId)
  if (sockets.size === 0) users.delete(userId)
  if (users.size === 0) rooms.delete(room)
}

export function hasMediaPresence(room: string, userId: string): boolean {
  return (rooms.get(room)?.get(userId)?.size ?? 0) > 0
}
