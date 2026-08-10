import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import Ghost from '../components/ui/Ghost'
import EmojiImg from '../components/EmojiImg'
import { Icon } from '../components/ui/Icon'
import SettingsModal from '../shell/SettingsModal'
import { fileUrl } from '../lib/net/api'
import { cx } from '../lib/ui'
import { formatTime, plural } from '../lib/format'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { useWelcome, useWelcomeSetup } from '../hooks/useWelcome'
import './welcome.css'

// Экран первого входа (десктоп). Заменяет дашборд «Главная», пока человек не обжился:
// у него нет ни сообществ, ни диалогов, и обычная главная показывала бы одни нули.
// Кому и как долго он достаётся — см. useIsNewcomer.
export default function WelcomeHome() {
  const nav = useNavigate()
  const { user } = useAppCtx()
  const { servers, conversations, nameOf } = useAppData()
  const { community, joining, error, joinCommunity, openWelcomeChat, openVoice, dismissWelcome } = useWelcome()

  const [settingsTab, setSettingsTab] = useState<'profile' | 'account' | null>(null)
  const { alert: alertCard, recoveryStep } = useWelcomeSetup()

  const meName = user.isGuest ? 'гость' : user.displayName || user.username

  const steps = [
    {
      id: 'profile',
      label: user.isGuest ? 'Выберите имя\nи аватар' : 'Поставьте\nаватар',
      icon: 'user-plus' as const,
      done: !!user.avatarUrl,
      action: () => setSettingsTab('profile'),
    },
    // Единственный шаг, который нельзя доделать задним числом: когда пароль уже
    // забыт, заводить код восстановления поздно.
    ...(recoveryStep
      ? [
          {
            id: 'recovery',
            label: 'Сохраните\nкод восстановления',
            icon: 'lock' as const,
            done: recoveryStep.done,
            action: () => setSettingsTab('account'),
          },
        ]
      : []),
    {
      id: 'community',
      label: 'Вступите в первое\nсообщество',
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

  const tryThis = [
    {
      id: 'message',
      icon: 'chat' as const,
      title: 'Отправить сообщение',
      sub: community ? 'Напишите в чат сообщества' : 'Напишите первому другу',
      action: () => (community ? openWelcomeChat() : nav('/friends')),
    },
    {
      id: 'voice',
      icon: 'mic' as const,
      title: 'Зайти в голосовую комнату',
      sub: 'Поговорите с участниками',
      action: () => (community ? openVoice() : nav('/communities')),
    },
    {
      id: 'friends',
      icon: 'friends' as const,
      title: 'Добавить друга',
      sub: 'Личка и звонки — между друзьями',
      action: () => nav('/friends'),
    },
  ]

  const right = (
    <div className="wc-right">
      {community && (
        <div className="wc-comm">
          <div
            className={cx('wc-comm-banner', !community.bannerUrl && 'empty')}
            style={
              community.bannerUrl
                ? { backgroundImage: `url(${fileUrl(community.bannerUrl)})`, backgroundSize: community.bannerFit === 'contain' ? 'contain' : 'cover' }
                : undefined
            }
          >
            {!community.bannerUrl && <Ghost size={92} className="wc-comm-banner-ghost" />}
            <span className="wc-comm-badge">
              <Avatar name={community.name} url={community.avatarUrl} size={72} />
            </span>
          </div>
          <div className="wc-comm-body">
            <div className="wc-comm-name">{community.name}</div>
            <div className="wc-comm-desc">
              {community.description || 'Официальное сообщество для новых участников.'}
            </div>
            <div className="wc-comm-members">
              {community.members.map((m) => (
                <Avatar key={m.id} name={nameOf(m)} url={m.avatarUrl} size={44} square={false} className="wc-comm-face" />
              ))}
              {community.memberCount > community.members.length && (
                <span className="wc-comm-more">+{community.memberCount - community.members.length}</span>
              )}
            </div>
            <button className="wc-comm-join" onClick={joinCommunity} disabled={joining}>
              <Icon name="communities" size={18} />
              {community.isMember ? 'Открыть' : joining ? 'Вступаем…' : 'Вступить'}
            </button>
            {error && <div className="wc-error">{error}</div>}
          </div>
        </div>
      )}

      <div className="wc-try">
        <div className="wc-try-title">Что попробовать</div>
        {tryThis.map((t) => (
          <button className="wc-try-item" key={t.id} onClick={t.action}>
            <span className="wc-try-ic">
              <Icon name={t.icon} size={20} />
            </span>
            <span className="wc-try-text">
              <span className="wc-try-name">{t.title}</span>
              <span className="wc-try-sub">{t.sub}</span>
            </span>
            <Icon name="chevron-right" size={18} className="wc-try-arrow" />
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <PageShell right={right} className="wc-shell" centerClassName="wc-center">
      <div className="wc-greet">
        <h1>
          Добро пожаловать, {meName}! <EmojiImg em="👋" className="wc-greet-wave" />
        </h1>
        <p>Рады видеть вас в TarnVeil. Давайте начнём.</p>
      </div>

      {alertCard && (
        <section className="wc-alert">
          <Ghost size={150} sparkles className="wc-alert-ghost" />
          <div className="wc-alert-body">
            <h2>{alertCard.title}</h2>
            <button className="wc-alert-btn" onClick={() => setSettingsTab(alertCard.tab)}>
              <Icon name="lock" size={18} />
              {alertCard.cta}
            </button>
          </div>
        </section>
      )}

      <h2 className="wc-sec-title">
        Начните за {steps.length} {plural(steps.length, 'шаг', 'шага', 'шагов')}
      </h2>
      <ol className="wc-steps">
        {steps.map((step, i) => (
          <li className={cx('wc-step', step.done && 'done')} key={step.id}>
            <button onClick={step.action}>
              <span className="wc-step-num">{step.done ? <Icon name="check" size={16} /> : i + 1}</span>
              <span className="wc-step-label">{step.label}</span>
            </button>
          </li>
        ))}
      </ol>

      {community && community.welcomeDiscussionId && (
        <section className="wc-chat">
          <Ghost size={148} variant="headphones" className="wc-chat-ghost" />
          <div className="wc-chat-bubble">
            <div className="wc-chat-title">Привет! Здесь помогут освоиться</div>
            <div className="wc-chat-sub">
              {community.welcomeDiscussionTitle
                ? `«${community.welcomeDiscussionTitle}» — общий чат в «${community.name}». Задавайте любые вопросы, вам ответят.`
                : `Общий чат в «${community.name}». Задавайте любые вопросы, вам ответят.`}
            </div>
            <div className="wc-chat-foot">
              <span className="wc-chat-meta">
                {community.welcomeDiscussionPosts > 0
                  ? `${community.welcomeDiscussionPosts} ${plural(community.welcomeDiscussionPosts, 'сообщение', 'сообщения', 'сообщений')}`
                  : 'Пока пусто — напишите первым'}
                {community.welcomeDiscussionUpdatedAt && community.welcomeDiscussionPosts > 0
                  ? ` · ${formatTime(community.welcomeDiscussionUpdatedAt)}`
                  : ''}
              </span>
              <button className="wc-chat-btn" onClick={openWelcomeChat} disabled={joining}>
                <Icon name="chat" size={17} /> Открыть приветственный чат
              </button>
            </div>
          </div>
        </section>
      )}

      <button className="wc-skip" onClick={dismissWelcome}>
        Больше не показывать это приветствие
      </button>

      {settingsTab && <SettingsModal initialTab={settingsTab} onClose={() => setSettingsTab(null)} />}
    </PageShell>
  )
}
