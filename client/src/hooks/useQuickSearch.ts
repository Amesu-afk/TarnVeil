import { useEffect, useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { api } from '../lib/net/api'
import { useDebouncedValue } from './useDebouncedValue'

export interface ContentHit {
  kind: 'post' | 'discussion'
  id: string
  serverId: string
  serverName: string
  discussionId: string
  text: string
}

// Общая логика квик-свитчера Ctrl+K — раньше вычислялась инлайново и одинаково в TopNav.tsx
// (десктоп) и MobileHome.tsx (мобильный поиск), теперь общий хук, чтобы третья категория
// (контент с сервера) не плодила третью копию одного и того же кода.
export function useQuickSearch(sq: string) {
  const { token } = useAppCtx()
  const { friends, conversations, servers, nameOf } = useAppData()
  const [contentHits, setContentHits] = useState<ContentHit[]>([])

  const peopleHits = sq ? friends.filter((f) => nameOf(f).toLowerCase().includes(sq)).slice(0, 5) : []
  const convoHits = sq
    ? conversations
        .filter((c) => nameOf(c.user).toLowerCase().includes(sq) && !peopleHits.some((p) => p.id === c.user.id))
        .slice(0, 4)
    : []
  const serverHits = sq ? servers.filter((s) => s.name.toLowerCase().includes(sq)).slice(0, 5) : []

  // Только сетевой запрос дебаунсим — локальная фильтрация выше и так мгновенная
  const debounced = useDebouncedValue(sq, 300)
  useEffect(() => {
    if (debounced.length < 2) {
      setContentHits([])
      return
    }
    let cancelled = false
    api
      .searchContent(debounced, token)
      .then((r) => {
        if (!cancelled) setContentHits(r.results ?? [])
      })
      .catch(() => {
        if (!cancelled) setContentHits([])
      })
    return () => {
      cancelled = true
    }
  }, [debounced, token])

  const hasHits = peopleHits.length + convoHits.length + serverHits.length + contentHits.length > 0

  return { peopleHits, convoHits, serverHits, contentHits, hasHits }
}
