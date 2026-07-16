import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type PersonUser } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import { formatLastSeen } from '../../lib/format'
import { cx } from '../../lib/ui'
import Avatar from './Avatar'
import ExpandableAvatar from './ExpandableAvatar'
import { Icon } from './Icon'
import Modal from './Modal'

interface UserProfileContextValue {
  openUserProfile: (profile: PersonUser) => void
}

const UserProfileContext = createContext<UserProfileContextValue | null>(null)

export function useUserProfile(): UserProfileContextValue {
  const value = useContext(UserProfileContext)
  if (!value) throw new Error('useUserProfile использован вне <UserProfileProvider>')
  return value
}

export function UserProfileProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { user } = useAppCtx()
  const data = useAppData()
  const voice = useVoiceCtx()
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const value = useMemo<UserProfileContextValue>(
    () => ({
      openUserProfile(nextProfile) {
        setProfile(nextProfile)
        setFeedback(null)
      },
    }),
    []
  )

  const close = () => {
    setProfile(null)
    setFeedback(null)
  }

  async function addFriend() {
    if (!profile || busy) return
    setBusy(true)
    try {
      const result = await data.addFriend(profile.username)
      setFeedback({ ok: result.ok, text: result.message })
    } finally {
      setBusy(false)
    }
  }

  async function removeFriend() {
    if (!profile || busy || !window.confirm(`Удалить ${data.nameOf(profile)} из друзей?`)) return
    setBusy(true)
    try {
      await data.removeFriend(profile.id)
      setFeedback({ ok: true, text: 'Пользователь удалён из друзей' })
    } catch (reason) {
      setFeedback({ ok: false, text: reason instanceof Error ? reason.message : 'Не удалось удалить из друзей' })
    } finally {
      setBusy(false)
    }
  }

  const online = profile ? data.online.has(profile.id) : false
  const friend = profile ? data.friends.some((item) => item.id === profile.id) : false
  const me = profile?.id === user.id

  return (
    <UserProfileContext.Provider value={value}>
      {children}
      {profile && (
        <Modal title="Профиль" onClose={close} className="user-profile-modal" overlayClassName="user-profile-overlay">
          <div className="user-profile-card">
            <ExpandableAvatar
              name={data.nameOf(profile)}
              url={profile.avatarUrl}
              size={84}
              online={online}
            />
            <div className="user-profile-name">{data.nameOf(profile)}</div>
            <div className="user-profile-username">@{profile.username}</div>
            <div className={cx('user-profile-status', online && 'online')}>
              {online ? data.statusOf(profile.id) || 'в сети' : formatLastSeen(profile.lastSeenAt)}
            </div>
            {!me && (
              <div className="user-profile-actions">
                <button
                  type="button"
                  className="user-profile-action primary"
                  onClick={() => {
                    const userId = profile.id
                    close()
                    navigate(`/messages/${userId}`)
                  }}
                >
                  <Icon name="chat" size={17} /> Написать
                </button>
                {/* Звонить можно только друзьям — сервер молча отбрасывает call_invite чужим
                    (areFriends в socket.ts), поэтому не-другу кнопку не показываем вовсе */}
                {friend && (
                  <button
                    type="button"
                    className="user-profile-action primary"
                    onClick={() => {
                      const peer = profile
                      close()
                      voice.startCall(peer)
                    }}
                  >
                    <Icon name="phone" size={17} /> Позвонить
                  </button>
                )}
                {friend ? (
                  <button type="button" className="user-profile-action" disabled={busy} onClick={() => void removeFriend()}>
                    Удалить из друзей
                  </button>
                ) : (
                  <button type="button" className="user-profile-action" disabled={busy} onClick={() => void addFriend()}>
                    <Icon name="user-plus" size={17} /> В друзья
                  </button>
                )}
              </div>
            )}
            {feedback && <div className={cx('user-profile-feedback', feedback.ok ? 'ok' : 'error')}>{feedback.text}</div>}
          </div>
        </Modal>
      )}
    </UserProfileContext.Provider>
  )
}

type ProfileAvatarProps = Omit<ComponentProps<typeof Avatar>, 'name' | 'url'> & {
  user: PersonUser
  buttonClassName?: string
}

export function ProfileAvatar({ user, buttonClassName, ...avatarProps }: ProfileAvatarProps) {
  const { openUserProfile } = useUserProfile()
  const name = user.displayName || user.username

  function open(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    openUserProfile(user)
  }

  return (
    <button
      type="button"
      className={cx('profile-avatar-button', buttonClassName)}
      aria-label={`Открыть профиль ${name}`}
      title={`Профиль ${name}`}
      onClick={open}
    >
      <Avatar {...avatarProps} name={name} url={user.avatarUrl} />
    </button>
  )
}

export function ProfileName({ user, className }: { user: PersonUser; className?: string }) {
  const { openUserProfile } = useUserProfile()
  const name = user.displayName || user.username
  return (
    <button
      type="button"
      className={cx('profile-name-button', className)}
      onClick={(event) => {
        event.stopPropagation()
        openUserProfile(user)
      }}
    >
      {name}
    </button>
  )
}
