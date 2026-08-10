import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Ghost from '../../components/ui/Ghost'
import EmojiImg from '../../components/EmojiImg'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import ThemePicker from '../../shell/ThemePicker'
import SettingsModal from '../../shell/SettingsModal'
import { cx } from '../../lib/ui'
import { plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { useWelcome, useWelcomeSetup } from '../../hooks/useWelcome'
import './mobile-ui.css'
import './welcome.mobile.css'

// Экран первого входа на узких экранах: та же логика, что у десктопного WelcomeHome
// (см. lib/useWelcome), одна колонка и порядок блоков под большой палец.
export default function MobileWelcome() {
  const nav = useNavigate()
  const { user } = useAppCtx()
  const { servers, conversations } = useAppData()
  const { community, joining, error, joinCommunity, openWelcomeChat, dismissWelcome } = useWelcome()

  const [settingsTab, setSettingsTab] = useState<'profile' | 'account' | null>(null)
  const { alert: alertCard, recoveryStep } = useWelcomeSetup()

  const meName = user.isGuest ? 'гость' : user.displayName || user.username

  const steps = [
    {
      id: 'profile',
      label: user.isGuest ? 'Выберите имя' : 'Аватар',
      icon: 'user-plus' as const,
      done: !!user.avatarUrl,
      action: () => setSettingsTab('profile'),
    },
    // См. WelcomeHome: доделать задним числом этот шаг нельзя.
    ...(recoveryStep
      ? [
          {
            id: 'recovery',
            label: 'Код\nвосстановления',
            icon: 'lock' as const,
            done: recoveryStep.done,
            action: () => setSettingsTab('account'),
          },
        ]
      : []),
    {
      id: 'community',
      label: 'Вступите\nв сообщество',
      icon: 'communities' as const,
      done: servers.length > 0,
      action: () => (community ? joinCommunity() : nav('/communities')),
    },
    {
      id: 'message',
      label: 'Отправьте\nсообщение',
      icon: 'send' as const,
      done: conversations.length > 0,
      action: () => (community ? openWelcomeChat() : nav('/friends')),
    },
  ]


  // Верхнего навбара на мобилке нет, и с приветственного экрана тоже должен быть путь
  // в настройки — иначе гость не доберётся до «Сохранить аккаунт» ничем, кроме карточки.
  const headerActions = (
    <>
      <ThemePicker btnClass="m-iconbtn" />
      <button className="m-avatar-btn" aria-label="Настройки" onClick={() => setSettingsTab('profile')}>
        <Avatar name={meName} url={user.avatarUrl} size={38} online />
      </button>
    </>
  )

  return (
    <div className="m-screen mw-screen">
      <MobileHeader
        large
        actions={headerActions}
        title={
          <span className="mw-greet">
            Добро пожаловать, {meName}! <EmojiImg em="👋" className="mw-greet-wave" />
          </span>
        }
      />

      {alertCard && (
        <section className="mw-alert">
          <Ghost size={92} sparkles className="mw-alert-ghost" />
          <div className="mw-alert-body">
            <div className="mw-alert-title">{alertCard.shortTitle}</div>
            <button className="mw-alert-btn" onClick={() => setSettingsTab(alertCard.tab)}>
              <Icon name="lock" size={16} /> {alertCard.cta}
            </button>
          </div>
        </section>
      )}

      <h2 className="mw-sec">
        Начните за {steps.length} {plural(steps.length, 'шаг', 'шага', 'шагов')}
      </h2>
      <ol className="mw-steps">
        {steps.map((step, i) => (
          <li className={cx('mw-step', step.done && 'done')} key={step.id}>
            <button onClick={step.action}>
              <span className="mw-step-num">{step.done ? <Icon name="check" size={14} /> : i + 1}</span>
              <span className="mw-step-ic">
                <Icon name={step.icon} size={22} />
              </span>
              <span className="mw-step-label">{step.label}</span>
            </button>
          </li>
        ))}
      </ol>

      {community && community.welcomeDiscussionId && (
        <button className="mw-row" onClick={openWelcomeChat} disabled={joining}>
          <Ghost size={76} variant="headphones" className="mw-row-ghost" />
          <span className="mw-row-body">
            <span className="mw-row-title">Привет! Здесь помогут освоиться</span>
            <span className="mw-row-sub">
              Общий чат новичков — задавайте любые вопросы, вам ответят.
            </span>
          </span>
          <Icon name="chevron-right" size={20} className="mw-row-arrow" />
        </button>
      )}

      {community && (
        <button className="mw-row" onClick={joinCommunity} disabled={joining}>
          <span className="mw-row-av">
            <Avatar name={community.name} url={community.avatarUrl} size={56} />
          </span>
          <span className="mw-row-body">
            <span className="mw-row-title">
              {community.name}
              <span className="mw-row-badge" aria-label="официальное сообщество">
                <Icon name="check" size={11} />
              </span>
            </span>
            <span className="mw-row-sub">
              {community.description || 'Официальное сообщество для новых участников.'}
            </span>
            <span className="mw-row-meta">
              {community.memberCount} {plural(community.memberCount, 'участник', 'участника', 'участников')}
              {community.isMember ? ' · вы участник' : joining ? ' · вступаем…' : ' · вступить в один клик'}
            </span>
          </span>
          <Icon name="chevron-right" size={20} className="mw-row-arrow" />
        </button>
      )}

      {error && <div className="mw-error">{error}</div>}

      <button className="mw-skip" onClick={dismissWelcome}>
        Больше не показывать это приветствие
      </button>

      {settingsTab && <SettingsModal initialTab={settingsTab} onClose={() => setSettingsTab(null)} />}
    </div>
  )
}
