import { useEffect, useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { api, type GlobalServerHit, type GlobalUserHit } from '../lib/net/api'
import { useDebouncedValue } from './useDebouncedValue'

export interface ContentHit {
  kind: 'post' | 'discussion'
  id: string
  serverId: string
  serverName: string
  discussionId: string
  text: string
}

// Область поиска. 'mine' — как раньше: друзья, диалоги, свои сообщества (локальная
// фильтрация) + посты и обсуждения своих сообществ (GET /search). 'global' — весь
// сервер: люди (в т.ч. не в друзьях) и ОТКРЫТЫЕ сообщества, где тебя ещё нет (GET /search/global).
export type SearchScope = 'mine' | 'global'

// Общая логика квик-свитчера Ctrl+K — раньше вычислялась инлайново и одинаково в TopNav.tsx
// (десктоп) и MobileHome.tsx (мобильный поиск), теперь общий хук, чтобы третья категория
// (контент с сервера) не плодила третью копию одного и того же кода.
export function useQuickSearch(sq: string, scope: SearchScope = 'mine') {
  const { token } = useAppCtx()
  const { friends, conversations, servers, nameOf } = useAppData()
  const [contentHits, setContentHits] = useState<ContentHit[]>([])
  const [globalUsers, setGlobalUsers] = useState<GlobalUserHit[]>([])
  const [globalServers, setGlobalServers] = useState<GlobalServerHit[]>([])
  // Ошибка сети отдельно от «ничего не найдено»: иначе сбой выглядит как честный пустой ответ.
  const [error, setError] = useState<string | null>(null)

  // Свои сущности фильтруются локально и только в режиме «свои» — в глобальном
  // режиме люди и сообщества приходят с сервера.
  const peopleHits = scope === 'mine' && sq ? friends.filter((f) => nameOf(f).toLowerCase().includes(sq)).slice(0, 5) : []
  const convoHits =
    scope === 'mine' && sq
      ? conversations
          .filter((c) => nameOf(c.user).toLowerCase().includes(sq) && !peopleHits.some((p) => p.id === c.user.id))
          .slice(0, 4)
      : []
  const serverHits = scope === 'mine' && sq ? servers.filter((s) => s.name.toLowerCase().includes(sq)).slice(0, 5) : []

  // Только сетевые запросы дебаунсим — локальная фильтрация выше и так мгновенная
  const debounced = useDebouncedValue(sq, 300)
  // Повтор после ошибки: тот же запрос с новым ключом.
  const [retryKey, setRetryKey] = useState(0)

  // Контент ищется только внутри СВОИХ сообществ — смысл есть только в режиме «свои».
  useEffect(() => {
    if (scope !== 'mine' || debounced.length < 2) {
      setContentHits([])
      setError(null)
      return
    }
    let cancelled = false
    setError(null)
    api
      .searchContent(debounced, token)
      .then((r) => {
        if (!cancelled) setContentHits(r.results ?? [])
      })
      .catch(() => {
        if (cancelled) return
        setContentHits([])
        setError('Не удалось выполнить поиск')
      })
    return () => {
      cancelled = true
    }
  }, [scope, debounced, token, retryKey])

  // Глобальные люди и открытые сообщества. Друзья сервером НЕ исключаются — карточка
  // профиля сама знает статус; свои сообщества исключаются на сервере (notIn).
  useEffect(() => {
    if (scope !== 'global' || debounced.length < 2) {
      setGlobalUsers([])
      setGlobalServers([])
      setError(null)
      return
    }
    let cancelled = false
    setError(null)
    api
      .searchGlobal(debounced, token)
      .then((r) => {
        if (cancelled) return
        setGlobalUsers(r.users ?? [])
        setGlobalServers(r.servers ?? [])
      })
      .catch(() => {
        if (cancelled) return
        setGlobalUsers([])
        setGlobalServers([])
        setError('Не удалось выполнить поиск')
      })
    return () => {
      cancelled = true
    }
  }, [scope, debounced, token, retryKey])

  const hasHits =
    peopleHits.length + convoHits.length + serverHits.length + contentHits.length + globalUsers.length + globalServers.length >
    0

  return {
    peopleHits,
    convoHits,
    serverHits,
    contentHits,
    globalUsers,
    globalServers,
    hasHits,
    error,
    retry: () => setRetryKey((key) => key + 1)
  }
}
