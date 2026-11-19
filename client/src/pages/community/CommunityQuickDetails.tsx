import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import { ProfileAvatar } from '../../components/ui/UserProfile'
import { Icon } from '../../components/ui/Icon'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import { fileUrl } from '../../lib/net/api'
import { plural } from '../../lib/format'
import { cx } from '../../lib/ui'
import { useLanguage } from '../../i18n/LanguageProvider'
import CommunityQuickDiscussions from './CommunityQuickDiscussions'
import CreateVoiceRoomModal from './CreateVoiceRoomModal'
import { useCommunitySection } from '../../hooks/useCommunitySection'

const VoiceScreenStage = lazy(() => import('./Voice').then((module) => ({ default: module.VoiceScreenStage })))

interface Props {
  community: Community
  pinned: boolean
  onTogglePin: () => void
  onShowMembers: () => void
  focusDiscussions?: boolean
}

export default function CommunityQuickDetails({ community, pinned, onTogglePin, onShowMembers, focusDiscussions }: Props) {
  const nav = useNavigate()
  const { user } = useAppCtx()
  const { online, voiceState, nameOf, reloadServers } = useAppData()
  const voice = useVoiceCtx()
  const screenShareSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia
  const { language } = useLanguage()
  const container = useRef<HTMLDivElement>(null)
  const voiceBodyId = useId()
  const [voiceExpanded, setVoiceExpanded] = useCommunitySection(community.id, 'voice')
  const [viewingScreenId, setViewingScreenId] = useState<string | null>(null)
  const [createRoomOpen, setCreateRoomOpen] = useState(false)

  useEffect(() => {
    setViewingScreenId(null)
  }, [community.id, voice.voiceChannelId])

  useEffect(() => {
    if (viewingScreenId && !voice.videos.some((video) => video.source === 'screen' && video.id === viewingScreenId)) {
      setViewingScreenId(null)
    }
  }, [viewingScreenId, voice.videos])

  useEffect(() => {
    if (!focusDiscussions && container.current?.parentElement) container.current.parentElement.scrollTop = 0
  }, [community.id, focusDiscussions])

  const voiceChannels = community.channels.filter((c) => c.type === 'voice')
  const onlineCount = community.members.filter((m) => online.has(m.id)).length
  const banner = community.bannerUrl ? fileUrl(community.bannerUrl) : null
  const myRole = community.members.find((m) => m.id === user.id)?.role
  const canManage = community.ownerId === user.id || !!user.isAdmin || myRole === 'admin'
  const canCreateRoom = canManage || community.members.some((member) => member.id === user.id)
  const joinedHere = voiceChannels.some((channel) => channel.id === voice.voiceChannelId)
  const base = `/communities/${community.id}`

  return (
    <div className="cmq-content" ref={container}>
      <header className={cx('cmq-hero', banner && 'has-cover')}>
        {banner && <div className="cmq-cover" aria-hidden="true"><div className="cmq-cover-backdrop" style={{ backgroundImage: `url(${banner})` }} /><img className={`cmq-cover-image fit-${community.bannerFit || 'contain'}`} src={banner} alt="" /></div>}
        <div className="cmq-hero-body">
          <ExpandableAvatar name={community.name} url={community.avatarUrl} size={60} />
          <div className="cmq-hero-info">
            <div className="cmq-title"><h1 data-i18n-skip>{community.name}</h1>{canManage && <span className="cmq-role"><Icon name="shield" size={12} />Управляю</span>}</div>
            <div className="cmq-stats">
              <span>{community.memberCount ?? community.members.length} {plural(community.memberCount ?? community.members.length, 'участник', 'участника', 'участников')}</span>
              <span>{voiceChannels.length} {plural(voiceChannels.length, 'комната', 'комнаты', 'комнат')}</span>
              <span className="cmq-online"><span className="cmq-online-dot" />{onlineCount} в сети</span>
            </div>
          </div>
          <div className="cmq-hero-actions">
            <button type="button" className="cmq-panel-button cmq-button" onClick={onShowMembers}><Icon name="friends" size={17} /><span>Участники</span></button>
            <button type="button" className={cx('cmq-pin', pinned && 'active')} aria-label={pinned ? 'Открепить сообщество' : 'Закрепить сообщество'} title={pinned ? 'Открепить сообщество' : 'Закрепить сообщество'} aria-pressed={pinned} onClick={onTogglePin}><Icon name="pin" size={19} /></button>
          </div>
        </div>
      </header>
      {community.description?.trim() && <p className="cmq-description" data-i18n-skip>{community.description.trim()}</p>}

      <section className="cmq-section" aria-label="Голосовые комнаты">
        <div className="cmq-section-head">
          <h2 aria-label="Голосовые комнаты"><button type="button" className="cmq-section-toggle" aria-label={voiceExpanded ? 'Свернуть голосовые комнаты' : 'Развернуть голосовые комнаты'} aria-expanded={voiceExpanded} aria-controls={voiceBodyId} onClick={() => { setVoiceExpanded(!voiceExpanded); if (voiceExpanded) setViewingScreenId(null) }}><Icon name={voiceExpanded ? 'chevron' : 'chevron-right'} size={15} /><Icon name="headphones" size={17} /><span>Голосовые комнаты</span><span className="cmq-section-count" aria-hidden="true" data-i18n-skip>{voiceChannels.length}</span></button></h2>
          <div className="cmq-section-actions">
            {joinedHere && <button type="button" className="cmq-room-control" aria-label="Экран разговора" title="Экран разговора" onClick={() => nav(`${base}/voice`)}><Icon name="maximize" size={17} /></button>}
            {canCreateRoom && <button type="button" className="cmq-button" onClick={() => { setVoiceExpanded(true); setCreateRoomOpen(true) }}><Icon name="plus" size={15} />Создать комнату</button>}
          </div>
        </div>
        <div id={voiceBodyId} hidden={!voiceExpanded}>
        {voiceExpanded && (voiceChannels.length > 0 ? <div className="cmq-voice-list">
          {voiceChannels.map((channel) => {
            const occupants = Array.from(new Map((voiceState[channel.id] || []).map((m) => [m.userId, m])).values())
            const joined = voice.voiceChannelId === channel.id
            const sharedScreens = joined ? voice.videos.filter((video) => video.source === 'screen') : []
            const viewingScreen = sharedScreens.find((video) => video.id === viewingScreenId)
            // Context меняется только после подтверждённого входа. Presence может
            // прийти чуть позже: показываем себя сразу, затем используем общий roster.
            if (joined && !occupants.some((member) => member.userId === user.id)) {
              occupants.push({ socketId: 'local', userId: user.id, username: user.username, displayName: user.displayName || user.username })
            }
            const entry = <>
              <span className="cmq-channel-icon voice"><Icon name="headphones" size={21} /></span>
              <span className="cmq-channel-info"><span className="cmq-channel-name" data-i18n-skip>{channel.name}{channel.isPrivate && <Icon name="lock" size={13} />}</span><span className={cx('cmq-channel-sub', (occupants.length > 0 || joined) && 'cmq-online')}>{joined ? 'Вы в этой комнате' : occupants.length > 0 ? `${occupants.length} ${plural(occupants.length, 'участник', 'участника', 'участников')} в комнате` : 'Комната свободна'}</span></span>
            </>
            return <div className={cx('cmq-voice-room', (occupants.length > 0 || joined) && 'occupied', joined && 'joined')} key={channel.id}>
              <div className={cx('cmq-room-main', joined && 'joined')}>
              {joined ? <div className="cmq-room-entry">{entry}</div> : <button type="button" className="cmq-room-entry" aria-label={`Присоединиться к комнате ${channel.name}`} onClick={() => voice.joinChannel(channel.id, channel.name)}>{entry}</button>}
              <div className="cmq-room-actions">
                {joined && <div className="cmq-room-controls" role="group" aria-label="Управление голосом">
                  {!voice.micError && <button type="button" className={cx('cmq-room-control', voice.muted && 'off')} onClick={voice.toggleMute} aria-label={voice.muted ? 'Включить микрофон' : 'Выключить микрофон'} title={voice.muted ? 'Включить микрофон' : 'Выключить микрофон'} aria-pressed={voice.muted}><Icon name={voice.muted ? 'mic-off' : 'mic'} size={17} /></button>}
                  <button type="button" className={cx('cmq-room-control', voice.deafened && 'off')} onClick={voice.toggleDeafen} aria-label={voice.deafened ? 'Включить звук' : 'Заглушить звук'} title={voice.deafened ? 'Включить звук' : 'Заглушить звук'} aria-pressed={voice.deafened}><Icon name={voice.deafened ? 'deafen' : 'headphones'} size={17} /></button>
                  <button type="button" className={cx('cmq-room-control', voice.screenOn && 'active')} onClick={voice.toggleScreen} aria-label={voice.screenOn ? 'Остановить демонстрацию' : 'Показать экран'} aria-pressed={voice.screenOn} disabled={!voice.screenOn && (!screenShareSupported || !voice.isConnected)} title={voice.screenOn ? 'Остановить демонстрацию' : !screenShareSupported ? 'Демонстрация недоступна' : !voice.isConnected ? 'Подключение к комнате…' : 'Показать экран'}><Icon name="screen" size={17} /></button>
                </div>}
                <button type="button" className="cmq-button" onClick={() => joined ? voice.leave() : voice.joinChannel(channel.id, channel.name)} aria-label={joined ? `Выйти из голосовой комнаты ${channel.name}` : `Войти в голосовую комнату ${channel.name}`}><span data-i18n-skip>{language === 'en' ? (joined ? 'Leave' : 'Join') : (joined ? 'Выйти' : 'Войти')}</span><Icon name={joined ? 'leave' : 'headphones'} size={15} /></button>
              </div>
              </div>
              {occupants.length > 0 && <div className="cmq-room-members" role="group" aria-label={`Участники голосовой комнаты ${channel.name}`}>
                {occupants.map((member) => {
                  const person = member.userId === user.id ? user : community.members.find((known) => known.id === member.userId) || { id: member.userId, username: member.username, displayName: member.displayName }
                  return <div className="cmq-room-member" key={member.userId}>
                    <ProfileAvatar user={person} size={28} />
                    <span className="cmq-room-member-name" data-i18n-skip>{nameOf(person)}</span>
                    {member.userId === user.id && <span className="cmq-room-self">Вы</span>}
                  </div>
                })}
              </div>}
              {sharedScreens.length > 0 && <div className="cmq-room-broadcasts">
                {sharedScreens.map((video) => {
                  const presenter = voice.participants.find((participant) => participant.username === video.identity || participant.identity === video.identity)
                  const person = community.members.find((member) => member.username === video.identity || member.id === video.identity)
                  const name = presenter?.name || (person ? nameOf(person) : video.identity)
                  return <div className="cmq-room-broadcast" key={video.id}>
                    <Icon name="screen" size={18} />
                    <div className="cmq-broadcast-info"><span className="cmq-broadcast-name" data-i18n-skip>{video.isLocal ? (language === 'en' ? 'Your screen' : 'Ваш экран') : name}</span><span className="cmq-broadcast-label">Демонстрация экрана</span></div>
                    <button type="button" className={cx('cmq-button', viewingScreenId === video.id && 'watching')} aria-label={video.isLocal ? 'Открыть предпросмотр демонстрации' : `Смотреть демонстрацию ${name}`} aria-pressed={viewingScreenId === video.id} onClick={() => setViewingScreenId(video.id)}><Icon name="play" size={14} /><span>{video.isLocal ? 'Предпросмотр' : 'Смотреть'}</span></button>
                  </div>
                })}
              </div>}
              {viewingScreen && <div className="cmq-room-streams"><Suspense fallback={<div className="cmq-section-empty" role="status">Загрузка демонстрации…</div>}><VoiceScreenStage videos={sharedScreens} participants={voice.participants} selectedVideoId={viewingScreen.id} onSelectVideo={setViewingScreenId} onLeave={() => setViewingScreenId(null)} /></Suspense></div>}
            </div>
          })}
        </div> : <div className="cmq-section-empty">Голосовых комнат пока нет.</div>)}
        </div>
      </section>

      <CommunityQuickDiscussions serverId={community.id} focus={focusDiscussions} />
      {createRoomOpen && canCreateRoom && <CreateVoiceRoomModal key={community.id} serverId={community.id} onClose={() => setCreateRoomOpen(false)} onCreated={() => { void reloadServers() }} />}
    </div>
  )
}
