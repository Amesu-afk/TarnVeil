import { useEffect, useMemo, useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type PersonUser } from '../app/AppData'
import { api } from '../lib/net/api'

// Общий элемент ленты Главной (ответ GET /discussions/recent). Десктопу нужны
// все поля, мобильному — подмножество; лишнее мобильный просто не читает.
export interface RecentDiscussion {
  id: string
  serverId: string
  serverName: string
  serverAvatarUrl?: string | null
  title: string
  preview: string
  tags: string[]
  author?: PersonUser | null
  posts: number
  updatedAt: string
  pinned: boolean
}

function sameRecentDiscussions(a: RecentDiscussion[], b: RecentDiscussion[]): boolean {
  if (a.length !== b.length) return false
  return a.every((item, index) => {
    const other = b[index]
    return item.id === other.id &&
      item.title === other.title &&
      item.preview === other.preview &&
      item.posts === other.posts &&
      item.updatedAt === other.updatedAt &&
      item.pinned === other.pinned &&
      item.serverName === other.serverName
  })
}

// Лента свежих обсуждений по всем сообществам одним запросом. Общий хук для
// десктопной и мобильной Главной: раньше обе копии грузили по запросу на
// каждое сообщество и логика уже расходилась. Зависимость — стабильный ключ
// состава сообществ, а не ссылка на массив: reconnect пересоздаёт servers
// даже когда ничего не изменилось, и лента не должна перезапрашиваться зря.
export function useRecentDiscussions(limit = 20): RecentDiscussion[] {
  const { token } = useAppCtx()
  const { servers } = useAppData()
  const [discussions, setDiscussions] = useState<RecentDiscussion[]>([])

  const serverCardsKey = useMemo(
    () => JSON.stringify(servers.map((s) => [s.id, s.name, s.avatarUrl])),
    [servers]
  )

  useEffect(() => {
    if (serverCardsKey === '[]') {
      setDiscussions([])
      return
    }
    let cancelled = false
    const controller = new AbortController()
    void api
      .recentDiscussions(token, limit, controller.signal)
      .then((d) => {
        if (cancelled) return
        const all = (d.discussions || []) as RecentDiscussion[]
        setDiscussions((prev) => (sameRecentDiscussions(prev, all) ? prev : all))
      })
      .catch(() => {
        // Сбой запроса не стирает уже показанную ленту.
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [serverCardsKey, token, limit])

  return discussions
}
