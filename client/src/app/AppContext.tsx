import { createContext, useContext } from 'react'

export interface AppUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  bio?: string | null
  createdAt?: string
  isAdmin?: boolean
  isGuest?: boolean
  welcomeCompletedAt?: string | null
  mustChangePassword?: boolean
  notifyDm?: boolean
  notifyMention?: boolean
  notifyCall?: boolean
  notifyEvent?: boolean
  dndEnabled?: boolean
}

// Общий контекст приложения: текущий пользователь, токен и колбэки авторизации.
// По мере миграции сюда переедут сокет и общие данные (друзья, личка, presence).
export interface AppCtx {
  user: AppUser
  token: string
  onLogout: () => void
  onUserUpdate: (user: AppUser) => void
  onTokenUpdate: (token: string) => void
}

const Ctx = createContext<AppCtx | null>(null)

export const AppProvider = Ctx.Provider

export function useAppCtx(): AppCtx {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAppCtx использован вне <AppProvider>')
  return v
}
