import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type WelcomeCommunity } from '../lib/net/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { recoveryCodeState } from '../lib/crypto/recoveryCodeSaved'

// Общая начинка экрана первого входа: одна и та же логика у десктопной и мобильной
// вёрстки, различается только подача.

// Решение «новичок или нет» принимается ОДИН раз за жизнь вкладки и дальше не
// меняется. Без заморозки первый же клик «Вступить» убирал бы экран из-под рук:
// человек нажимает шаг — и вместе с ответом сервера теряет страницу, на которой
// стоял. Переменная модульная, а не ref: тот же вопрос задают и главная, и
// гостевая плашка, и ответ у них обязан быть один.
let frozen: { userId: string; newcomer: boolean } | null = null
const frozenListeners = new Set<() => void>()

function subscribeToFrozen(listener: () => void) {
  frozenListeners.add(listener)
  return () => frozenListeners.delete(listener)
}

function getFrozenSnapshot() {
  return frozen
}

function freezeNewcomerDecision(userId: string, newcomer: boolean) {
  if (frozen?.userId === userId) return
  frozen = { userId, newcomer }
  frozenListeners.forEach((listener) => listener())
}
// Чтобы два вызывающих не отправили завершение дважды.
let completing: string | null = null

export function useIsNewcomer(): boolean {
  const { user, token, onUserUpdate } = useAppCtx()
  const { dataReady, servers, conversations } = useAppData()
  const completed = !!user.welcomeCompletedAt
  const frozenSnapshot = useSyncExternalStore(subscribeToFrozen, getFrozenSnapshot, getFrozenSnapshot)

  // До первой загрузки списков не показываем шаги с ложными нулями: пустые списки на
  // старте и пустые списки у новичка выглядят одинаково.
  useEffect(() => {
    if (!completed && dataReady && frozenSnapshot?.userId !== user.id) {
      // Экран заменяет главную целиком, потому что у новичка она показывала бы одни
      // нули. Если показывать уже есть что — нулей нет, и главная полезнее знакомства.
      freezeNewcomerDecision(user.id, servers.length === 0 && conversations.length === 0)
    }
  }, [completed, conversations.length, dataReady, frozenSnapshot?.userId, servers.length, user.id])
  const settled = !completed && dataReady && frozenSnapshot?.userId === user.id && !frozenSnapshot.newcomer

  // Пришёл уже обжившимся — закрываем знакомство на сервере, иначе экран встречал бы
  // его и дальше, включая другие устройства. Тому, кто обжился ПРЯМО СЕЙЧАС, отметка
  // не ставится: он досматривает знакомство до конца сессии, а закроется оно при
  // следующем заходе — этой же веткой.
  useEffect(() => {
    if (!settled || completing === user.id) return
    completing = user.id
    void api
      .completeWelcome(token)
      .then(({ welcomeCompletedAt }) => onUserUpdate({ ...user, welcomeCompletedAt }))
      .catch(() => {
        // Не вышло — попробуем при следующем заходе; экран и так уже не показывается.
        completing = null
      })
  }, [settled, token, user, onUserUpdate])

  if (completed || !dataReady) return false
  return frozenSnapshot?.userId === user.id && frozenSnapshot.newcomer
}

export interface WelcomeAlert {
  title: string
  /** Та же мысль в одну строку — на узком экране полная не помещается. */
  shortTitle: string
  cta: string
  tab: 'profile' | 'account'
}

export interface WelcomeSetup {
  /** Карточка-предупреждение под приветствием, или null, если предупреждать не о чем. */
  alert: WelcomeAlert | null
  /** Шаг «сохраните код восстановления», или null — гостю он не адресован. */
  recoveryStep: { done: boolean } | null
}

/** Что из настройки безопасности осталось недоделанным.
 *
 * Один запрос на оба ответа: и карточка, и шаг спрашивают одно и то же — заведён ли
 * код, — и два хука означали бы два обращения к серверу на один экран.
 */
export function useWelcomeSetup(): WelcomeSetup {
  const { user, token } = useAppCtx()
  // null — ещё не спрашивали; пока не знаем, ничего не утверждаем, чтобы шаг не
  // перескакивал из невыполненного в выполненный на глазах.
  const [hasRecoveryCode, setHasRecoveryCode] = useState<boolean | null>(null)
  useEffect(() => {
    if (user.isGuest) return // гостю нечего восстанавливать — у него ещё нет пароля
    let cancelled = false
    api
      .keysMe(token)
      .then((keys) => {
        if (!cancelled) setHasRecoveryCode(!!keys.recoveryEncPrivKey)
      })
      .catch(() => {
        if (!cancelled) setHasRecoveryCode(null)
      })
    return () => {
      cancelled = true
    }
  }, [token, user.isGuest])

  if (user.isGuest) {
    // Гостю код восстановления не нужен: пароля у него ещё нет, и терять нечего —
    // теряется сам аккаунт, о чём и говорит карточка.
    return {
      alert: {
        title: 'Ваш гостевой профиль хранится только на этом устройстве',
        shortTitle: 'Профиль хранится только на этом устройстве',
        cta: 'Сохранить аккаунт',
        tab: 'account'
      },
      recoveryStep: null
    }
  }

  // Шаг считается сделанным, ПОКА НЕ ДОКАЗАНО обратное. Доказательств два: кода нет
  // вовсе, либо на этом устройстве его показали и человек прошёл мимо. Если сведений
  // нет (код показывали на другом устройстве), шаг закрыт: подгонять к выпуску нового
  // кода нельзя — новый обесценит тот, что человек, возможно, уже надёжно сохранил.
  const saved = recoveryCodeState(user.id)
  const done = hasRecoveryCode !== false && saved !== 'skipped'
  return { alert: null, recoveryStep: { done } }
}

export interface WelcomeState {
  community: WelcomeCommunity | null
  loading: boolean
  joining: boolean
  error: string | null
  /** Вступить в официальное сообщество и открыть его */
  joinCommunity: () => void
  /** Открыть приветственный чат (вступив, если ещё не участник) */
  openWelcomeChat: () => void
  /** Открыть голосовые комнаты официального сообщества */
  openVoice: () => void
  /** Явно завершить знакомство и больше не показывать полноэкранный экран */
  dismissWelcome: () => void
}

export function useWelcome(): WelcomeState {
  const nav = useNavigate()
  const { token, user, onUserUpdate } = useAppCtx()
  const { reloadServers } = useAppData()
  const [community, setCommunity] = useState<WelcomeCommunity | null>(null)
  const [loading, setLoading] = useState(true)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .welcome(token)
      .then((d) => {
        if (!cancelled) setCommunity(d.community)
      })
      .catch(() => {
        // Сервер старой версии или сеть — блок официального сообщества просто не рисуем
        if (!cancelled) setCommunity(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [token])

  // Вступление идемпотентно на сервере, но два параллельных запроса нам всё равно ни к чему:
  // на экране две кнопки, ведущие в одно и то же сообщество.
  const ensureMember = useCallback(async (): Promise<boolean> => {
    if (!community) return false
    if (community.isMember) return true
    setJoining(true)
    setError(null)
    try {
      await api.joinWelcomeCommunity(token)
      await reloadServers()
      setCommunity((prev) => (prev ? { ...prev, isMember: true, memberCount: prev.memberCount + 1 } : prev))
      return true
    } catch {
      setError('Не удалось вступить в сообщество. Попробуйте ещё раз.')
      return false
    } finally {
      setJoining(false)
    }
  }, [community, token, reloadServers])

  const joinCommunity = useCallback(() => {
    if (!community) return
    void ensureMember().then((ok) => {
      if (ok) void nav(`/communities/${community.id}`)
    })
  }, [community, ensureMember, nav])

  const openWelcomeChat = useCallback(() => {
    if (!community) return
    void ensureMember().then((ok) => {
      if (!ok) return
      // Чата может не быть: сообщество отметили официальным, а обсуждение ещё не завели
      void nav(
        community.welcomeDiscussionId
          ? `/communities/${community.id}/discussions/${community.welcomeDiscussionId}`
          : `/communities/${community.id}/discussions`
      )
    })
  }, [community, ensureMember, nav])

  const openVoice = useCallback(() => {
    if (!community) return
    void ensureMember().then((ok) => {
      if (ok) void nav(`/communities/${community.id}/voice`)
    })
  }, [community, ensureMember, nav])

  const dismissWelcome = useCallback(() => {
    setError(null)
    void api.completeWelcome(token)
      .then(({ welcomeCompletedAt }) => {
        onUserUpdate({ ...user, welcomeCompletedAt })
      })
      .catch(() => {
        setError('Не удалось сохранить завершение знакомства. Попробуйте ещё раз.')
      })
  }, [token, user, onUserUpdate])

  return { community, loading, joining, error, joinCommunity, openWelcomeChat, openVoice, dismissWelcome }
}
