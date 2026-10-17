import { useCallback, useState } from 'react'
import { useAppCtx } from '../app/AppContext'

function readExpanded(key: string): boolean {
  try { return localStorage.getItem(key) !== 'collapsed' } catch { return true }
}

export function useCommunitySection(serverId: string, section: 'voice' | 'text') {
  const { user } = useAppCtx()
  const key = `community-section:${user.id}:${serverId}:${section}`
  const [state, setState] = useState(() => ({ key, expanded: readExpanded(key) }))
  const expanded = state.key === key ? state.expanded : readExpanded(key)
  const setExpanded = useCallback((next: boolean) => {
    setState((previous) => previous.key === key && previous.expanded === next ? previous : { key, expanded: next })
    try { localStorage.setItem(key, next ? 'expanded' : 'collapsed') } catch { /* Выбор работает и без хранилища. */ }
  }, [key])
  return [expanded, setExpanded] as const
}
