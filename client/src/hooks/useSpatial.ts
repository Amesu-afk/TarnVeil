import { useCallback, useEffect, useRef, useState } from 'react'
import type { Socket } from 'socket.io-client'

// Пространственная аудио-комната: синхронизация позиций участников по сокету и расчёт громкости
// по расстоянию. Координаты нормированы [0..1] (не зависят от размера холста). Громкость
// применяется через setSpatialGains из useVoice (громкость TarnMedia по участникам).

export interface SpatialPeer {
  userId: string
  username: string
  name: string
  avatarUrl: string | null
  x: number
  y: number
}
export type ProximityTier = 'near' | 'mid' | 'far'

// Радиусы слышимости в нормированных координатах. До NEAR — полная громкость, после FAR — тишина.
export const HEAR_NEAR = 0.05
export const HEAR_FAR = 0.15
const NEAR = HEAR_NEAR
const FAR = HEAR_FAR

export function tierOfDistance(d: number): ProximityTier {
  return d <= NEAR ? 'near' : d < FAR ? 'mid' : 'far'
}
function gainOfDistance(d: number): number {
  if (d <= NEAR) return 1
  if (d >= FAR) return 0
  return 1 - (d - NEAR) / (FAR - NEAR) // линейное затухание 1→0
}
function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export interface SpatialReaction {
  id: number
  userId: string
  emoji: string
}

export interface SpatialApi {
  active: boolean
  peers: SpatialPeer[]
  myPos: { x: number; y: number }
  moveMe: (x: number, y: number) => void
  distanceTo: (userId: string) => number
  reactions: SpatialReaction[]
  sendReaction: (emoji: string) => void
}

export function useSpatial(
  socket: Socket | null,
  voiceChannelId: string | null,
  meUserId: string,
  setSpatialGains: (gains: Record<string, number>) => void,
  isConnected?: boolean
): SpatialApi {
  const active = !!voiceChannelId && voiceChannelId.startsWith('spatial:') && !!isConnected
  const [peers, setPeers] = useState<Record<string, SpatialPeer>>({})
  const [myPos, setMyPos] = useState(() => ({ x: 0.5, y: 0.5 }))
  const [reactions, setReactions] = useState<SpatialReaction[]>([])
  const myPosRef = useRef(myPos)
  const moveAt = useRef(0)
  const trailing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const reactId = useRef(0)
  const reactTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())

  // Показать всплывающую реакцию над аватаром userId и убрать её через ~2.8с.
  const pushReaction = useCallback((userId: string, emoji: string) => {
    const id = ++reactId.current
    setReactions((prev) => [...prev, { id, userId, emoji }])
    const t = setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id))
      reactTimers.current.delete(t)
    }, 2800)
    reactTimers.current.add(t)
  }, [])
  // setSpatialGains пересоздаётся каждый рендер useVoice — держим в рефе, чтобы он не попадал
  // в зависимости эффектов (иначе вход/выход из комнаты дёргался бы на каждом ререндере).
  const setGainsRef = useRef(setSpatialGains)
  useEffect(() => {
    setGainsRef.current = setSpatialGains
  }, [setSpatialGains])

  // Вход/выход из комнаты при смене активности + подписка на синхронизацию позиций.
  useEffect(() => {
    if (!socket || !active || !voiceChannelId) return
    const reactionTimers = reactTimers.current
    // Стартуем не в центре, а со случайной точки — чтобы участники не накладывались друг на друга.
    const start = { x: 0.32 + Math.random() * 0.36, y: 0.32 + Math.random() * 0.36 }
    myPosRef.current = start
    setMyPos(start)
    setPeers({})
    socket.emit('spatial_join', { room: voiceChannelId, x: start.x, y: start.y })

    const onState = (d: { room: string; peers: SpatialPeer[] }) => {
      if (d.room !== voiceChannelId) return
      const map: Record<string, SpatialPeer> = {}
      for (const p of d.peers) if (p.userId !== meUserId) map[p.userId] = p
      setPeers(map)
    }
    const onMoved = (d: { userId: string; x: number; y: number }) => {
      if (d.userId === meUserId) return
      setPeers((prev) => (prev[d.userId] ? { ...prev, [d.userId]: { ...prev[d.userId], x: d.x, y: d.y } } : prev))
    }
    const onLeft = (d: { userId: string }) => {
      setPeers((prev) => {
        if (!prev[d.userId]) return prev
        const next = { ...prev }
        delete next[d.userId]
        return next
      })
    }
    const onReaction = (d: { userId: string; emoji: string }) => pushReaction(d.userId, d.emoji)
    socket.on('spatial_state', onState)
    socket.on('spatial_moved', onMoved)
    socket.on('spatial_left', onLeft)
    socket.on('spatial_reaction', onReaction)
    return () => {
      socket.off('spatial_state', onState)
      socket.off('spatial_moved', onMoved)
      socket.off('spatial_left', onLeft)
      socket.off('spatial_reaction', onReaction)
      clearTimeout(trailing.current)
      reactionTimers.forEach(clearTimeout)
      reactionTimers.clear()
      socket.emit('spatial_leave')
      setPeers({})
      setReactions([])
      setGainsRef.current({}) // снять пространственное приглушение — вернуть обычную громкость
    }
  }, [socket, active, voiceChannelId, meUserId, pushReaction])

  // Пересчёт громкости по расстоянию при любом изменении позиций (моей или чужих).
  useEffect(() => {
    if (!active) return
    const gains: Record<string, number> = {}
    for (const p of Object.values(peers)) gains[p.username] = gainOfDistance(dist(myPos, p))
    setGainsRef.current(gains)
  }, [active, peers, myPos])

  // Подвинуть себя: локально сразу, на сервер — троттлингом ~60мс с гарантированной финальной точкой.
  const moveMe = useCallback(
    (x: number, y: number) => {
      const nx = x < 0 ? 0 : x > 1 ? 1 : x
      const ny = y < 0 ? 0 : y > 1 ? 1 : y
      myPosRef.current = { x: nx, y: ny }
      setMyPos({ x: nx, y: ny })
      const emit = () => {
        moveAt.current = Date.now()
        socket?.emit('spatial_move', myPosRef.current)
      }
      clearTimeout(trailing.current)
      const since = Date.now() - moveAt.current
      if (since >= 60) emit()
      else trailing.current = setTimeout(emit, 60 - since)
    },
    [socket]
  )

  const distanceTo = useCallback(
    (userId: string) => {
      const p = peers[userId]
      return p ? dist(myPos, p) : Infinity
    },
    [peers, myPos]
  )

  // Отправить реакцию: всем в комнате по сокету + сразу показать у себя (socket.to не шлёт себе).
  const sendReaction = useCallback(
    (emoji: string) => {
      socket?.emit('spatial_react', { emoji })
      pushReaction(meUserId, emoji)
    },
    [socket, meUserId, pushReaction]
  )

  return { active, peers: Object.values(peers), myPos, moveMe, distanceTo, reactions, sendReaction }
}
