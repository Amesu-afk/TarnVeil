import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { confirmDialog, reportErrorDialog } from '../../components/ui/Dialogs'
import UserAudioMenu, { type UserAudioMenuState } from '../../components/ui/UserAudioMenu'
import { useUserProfile } from '../../components/ui/UserProfile'
import TranslatedName from '../../components/ui/TranslatedName'
import { cx } from '../../lib/ui'
import { api } from '../../lib/net/api'
import { formatEventWhen, plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import { useVoiceCtx, useVoiceLive } from '../../app/VoiceProvider'
import type { CallParticipant, CallVideo } from '../../hooks/useVoice'
import CmSection from './CmSection'
import SpatialRoom from './SpatialRoom'
import CreateVoiceRoomModal from './CreateVoiceRoomModal'
import VoiceParticipants from './VoiceParticipants'

interface EventItem {
  id: string
  channelId: string | null
  title: string
  description: string
  startAt: string
  durationMin: number
  organizer: { id: string; username: string; displayName?: string | null; avatarUrl?: string | null }
  going: number
  myRsvp: 'going' | 'declined' | null
  live: boolean
}

function durLabel(min: number): string {
  if (min < 60) return `${min} мин`
  const h = min / 60
  return `${Number.isInteger(h) ? h : h.toFixed(1)} ч`
}

function useAttachedVideo(video: CallVideo) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const track = video.track

  useEffect(() => {
    const element = videoRef.current
    if (!element) return
    track.attach(element)
    return () => {
      track.detach(element)
    }
  }, [track])

  return videoRef
}

function VoiceScreenShare({ video, label }: { video: CallVideo; label: string }) {
  const frameRef = useRef<HTMLDivElement>(null)
  const videoRef = useAttachedVideo(video)
  const [isFS, setIsFS] = useState(false)

  useEffect(() => {
    const onFSChange = () => {
      const frame = frameRef.current
      const fsEl = document.fullscreenElement
      setIsFS(!!(fsEl && (fsEl === frame || frame?.contains(fsEl))))
    }
    document.addEventListener('fullscreenchange', onFSChange)
    return () => document.removeEventListener('fullscreenchange', onFSChange)
  }, [])

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {})
      return
    }
    const frame = frameRef.current
    if (frame?.requestFullscreen) {
      frame.requestFullscreen().catch(() => {})
      return
    }
    const mobileVideo = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    mobileVideo?.webkitEnterFullscreen?.()
  }

  return (
    <div className="cmu-vscreen" ref={frameRef}>
      <video ref={videoRef} autoPlay playsInline muted />
      <span>{label}</span>
      {!video.isLocal && (
        <button
          type="button"
          title={isFS ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
          aria-label={isFS ? 'Свернуть полноэкранный режим' : `Открыть демонстрацию ${label} во весь экран`}
          onClick={toggleFullscreen}
        >
          <Icon name={isFS ? 'minimize' : 'maximize'} size={18} />
        </button>
      )}
    </div>
  )
}

function VoiceScreenPreview({ video }: { video: CallVideo }) {
  const videoRef = useAttachedVideo(video)
  return <video ref={videoRef} autoPlay playsInline muted aria-hidden="true" />
}

function screenPresenter(video: CallVideo, participants: CallParticipant[]): CallParticipant | undefined {
  return participants.find((participant) => (
    participant.username === video.identity || participant.identity === video.identity
  ))
}

export function VoiceScreenStage({
  videos,
  participants,
  selectedVideoId,
  onSelectVideo,
  onLeave,
}: {
  videos: CallVideo[]
  participants: CallParticipant[]
  selectedVideoId?: string | null
  onSelectVideo?: (videoId: string) => void
  onLeave?: () => void
}) {
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null)
  const activeId = selectedVideoId ?? internalSelectedId
  const activeVideo = videos.find((video) => video.id === activeId) || videos[0]

  if (!activeVideo) return null

  const activeParticipant = screenPresenter(activeVideo, participants)
  const activeName = activeVideo.isLocal ? 'Вы' : activeParticipant?.name || activeVideo.identity
  const activeLabel = activeVideo.isLocal ? 'Ваш экран' : `Экран: ${activeName}`
  const multiple = videos.length > 1

  return (
    <section className="cmu-vshare-stage" aria-label="Демонстрации экрана">
      <div className="cmu-vshare-status" aria-live="polite">
        <Icon name="screen" size={16} />
        <span>
          {multiple ? 'Несколько демонстраций' : 'Демонстрация экрана'}
          <i aria-hidden="true">·</i>
          <b>Активная: {activeName}</b>
        </span>
        {onLeave && (
          <button type="button" className="cmu-vshare-leave" onClick={onLeave}>
            Закрыть просмотр
          </button>
        )}
      </div>

      {multiple && (
        <div className="cmu-vscreens" role="tablist" aria-label="Выберите демонстрацию">
          {videos.map((video, index) => {
            const participant = screenPresenter(video, participants)
            const name = video.isLocal ? 'Вы' : participant?.name || video.identity
            const active = video.id === activeVideo.id
            return (
              <button
                key={video.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`Открыть демонстрацию: ${name}`}
                className={cx('cmu-vscreen-tab', active && 'active')}
                onClick={() => {
                  if (onSelectVideo) onSelectVideo(video.id)
                  else setInternalSelectedId(video.id)
                }}
              >
                <span className="cmu-vscreen-thumb">
                  {active ? <VoiceScreenPreview video={video} /> : <Icon name="screen" size={24} />}
                </span>
                <span className="cmu-vscreen-index">{index + 1}</span>
                <span className="cmu-vscreen-name">{name}</span>
              </button>
            )
          })}
        </div>
      )}

      <VoiceScreenShare video={activeVideo} label={activeLabel} />
    </section>
  )
}

export function VoiceScreenViewer({
  videos,
  participants,
  selectedVideoId,
  onSelectVideo,
  onClose,
}: {
  videos: CallVideo[]
  participants: CallParticipant[]
  selectedVideoId: string | null
  onSelectVideo: (videoId: string) => void
  onClose: () => void
}) {
  if (!selectedVideoId || !videos.some((video) => video.id === selectedVideoId)) return null

  return (
    <VoiceScreenStage
      videos={videos}
      participants={participants}
      selectedVideoId={selectedVideoId}
      onSelectVideo={onSelectVideo}
      onLeave={onClose}
    />
  )
}

export default function Voice() {
  const pageRef = useRef<HTMLDivElement>(null)
  const community = useOutletContext<Community>()
  const { token, user } = useAppCtx()
  const data = useAppData()
  const voice = useVoiceCtx()
  const live = useVoiceLive()
  const { openUserProfile } = useUserProfile()
  const isOwner = community.ownerId === user.id
  const myRole = community.members.find((m) => m.id === user.id)?.role
  const canManage = isOwner || !!user.isAdmin || myRole === 'admin'
  const rooms = community.channels.filter((c) => c.type === 'voice')
  const spatialRoomId = `spatial:${community.id}`
  const inSpatial = voice.voiceChannelId === spatialRoomId

  const [events, setEvents] = useState<EventItem[]>([])
  const [roomOpen, setRoomOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  // Меню участника: динамик открывает громкость, правый клик — громкость и локальный mute.
  const [audioMenu, setAudioMenu] = useState<UserAudioMenuState | null>(null)
  // Экран подключается только после клика по кнопке стримера в списке участников.
  const [viewingScreenId, setViewingScreenId] = useState<string | null>(null)

  useEffect(() => {
    setViewingScreenId(null)
  }, [voice.voiceChannelId])

  useEffect(() => {
    if (viewingScreenId && !voice.videos.some((video) => video.source === 'screen' && video.id === viewingScreenId)) {
      setViewingScreenId(null)
    }
  }, [viewingScreenId, voice.videos])

  // Переименование комнат
  const [editRoomOpen, setEditRoomOpen] = useState(false)
  const [editRoomId, setEditRoomId] = useState('')
  const [editRoomName, setEditRoomName] = useState('')

  // создание встречи
  const [evOpen, setEvOpen] = useState(false)
  const [evTitle, setEvTitle] = useState('')
  const [evDesc, setEvDesc] = useState('')
  const [evWhen, setEvWhen] = useState('')
  const [evDur, setEvDur] = useState('30')
  const [evRoom, setEvRoom] = useState('')
  const [evErr, setEvErr] = useState('')

  async function loadEvents() {
    try {
      const d = await api.listEvents(community.id, token)
      setEvents(d.events)
    } catch {
      setEvents([])
    }
  }
  useEffect(() => {
    void loadEvents()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [community.id, token])

  useEffect(() => {
    if (!inSpatial) return
    pageRef.current?.closest<HTMLElement>('.cmu-center')?.scrollTo({ top: 0, behavior: 'auto' })
  }, [inSpatial])

  async function renameRoom(e: FormEvent) {
    e.preventDefault()
    if (!editRoomName.trim() || busy) return
    setBusy(true)
    try {
      await api.renameChannel(editRoomId, editRoomName.trim(), token)
      data.reload()
      setEditRoomOpen(false)
    } catch {
      /* игнор */
    } finally {
      setBusy(false)
    }
  }

  async function deleteRoom(id: string, name: string) {
    if (!(await confirmDialog({ title: 'Удалить голосовую комнату?', message: name, confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.deleteChannel(id, token)
      data.reload()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  async function createEvent(e: FormEvent) {
    e.preventDefault()
    if (!evTitle.trim() || !evWhen || busy) return
    setBusy(true)
    setEvErr('')
    try {
      await api.createEvent(
        community.id,
        {
          title: evTitle.trim(),
          description: evDesc.trim(),
          startAt: new Date(evWhen).toISOString(),
          durationMin: Number(evDur),
          channelId: evRoom || null,
        },
        token
      )
      setEvOpen(false)
      setEvTitle('')
      setEvDesc('')
      setEvWhen('')
      setEvRoom('')
      await loadEvents()
    } catch (e2) {
      setEvErr(e2 instanceof Error ? e2.message : 'Не удалось')
    } finally {
      setBusy(false)
    }
  }

  function rsvp(ev: EventItem, status: 'going' | 'declined') {
    setEvents((prev) =>
      prev.map((e) => {
        if (e.id !== ev.id) return e
        let going = e.going
        if (status === 'going' && e.myRsvp !== 'going') going++
        if (status !== 'going' && e.myRsvp === 'going') going--
        return { ...e, myRsvp: status, going: Math.max(0, going) }
      })
    )
    api.rsvpEvent(ev.id, status, token).catch(() => loadEvents())
  }

  async function delEvent(ev: EventItem) {
    if (!(await confirmDialog({ title: 'Удалить встречу?', message: ev.title, confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.deleteEvent(ev.id, token)
      await loadEvents()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  function joinEventRoom(ev: EventItem) {
    if (!ev.channelId) return
    const ch = community.channels.find((c) => c.id === ev.channelId)
    voice.joinChannel(ev.channelId, ch?.name || ev.title)
  }

  const liveEvents = events.filter((e) => e.live)
  const upcoming = events.filter((e) => !e.live)

  function renderEvent(ev: EventItem) {
    const ch = ev.channelId ? community.channels.find((c) => c.id === ev.channelId) : null
    const canDel = ev.organizer.id === user.id || canManage
    const here = !!ev.channelId && voice.voiceChannelId === ev.channelId
    return (
      <div className={cx('cmu-ev-card', ev.live && 'live')} key={ev.id}>
        <div className="cmu-ev-when">
          <Icon name={ev.live ? 'headphones' : 'bell'} size={18} />
        </div>
        <div className="cmu-ev-info">
          <div className="cmu-ev-title">
            {ev.title}
            {ev.live && <span className="cmu-ev-livebadge">идёт</span>}
          </div>
          {ev.description && <div className="cmu-ev-desc">{ev.description}</div>}
          <div className="cmu-ev-meta">
            <span>
              {formatEventWhen(ev.startAt)} · {durLabel(ev.durationMin)}
            </span>
            <span>· {ev.going} идут</span>
            {ch && (
              <span>
                · 🔊 <TranslatedName name={ch.name} />
              </span>
            )}
          </div>
        </div>
        <div className="cmu-ev-actions">
          {ev.channelId &&
            (here ? (
              <button className="cmu-vbtn leave" onClick={voice.leave}>
                Выйти
              </button>
            ) : (
              <button className="cmu-vbtn join" onClick={() => joinEventRoom(ev)}>
                Войти
              </button>
            ))}
          <button className={cx('cmu-ev-rsvp', ev.myRsvp === 'going' && 'yes')} onClick={() => rsvp(ev, 'going')}>
            Пойду
          </button>
          <button className={cx('cmu-ev-rsvp', ev.myRsvp === 'declined' && 'no')} onClick={() => rsvp(ev, 'declined')}>
            Не пойду
          </button>
          {canDel && (
            <button className="cmu-ev-del" onClick={() => delEvent(ev)} title="Удалить встречу">
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <CmSection>
      <div ref={pageRef} className={cx('cmu-voice-page', inSpatial && 'in-room')}>
        <div className="cmu-head cmu-head-row cmu-voice-head">
          <div>
            <h1>Голосовые</h1>
            <p>Комнаты и встречи сообщества {community.name}</p>
          </div>
          <div style={{ display: 'flex', gap: 'var(--sp-2)' }}>
            <button className="cmu-invite-btn" onClick={() => setEvOpen(true)}>
              <Icon name="bell" size={18} /> Создать встречу
            </button>
          </div>
        </div>

        {/* Пространственная аудио-комната — фишка сообщества */}
        {inSpatial ? (
          <>
            <div className="cmu-room-kicker">
              <div>
                <h2>Пространственная аудио-комната</h2>
                <div className="cmu-room-channel">
                  <span>
                    <Icon name="headphones" size={18} />
                  </span>
                  <b>Разговорка</b>
                  <i>{voice.participants.length || 1} участников</i>
                </div>
              </div>
            </div>
            <SpatialRoom />
          </>
        ) : (
          <div className="sp-entry">
            <div className="sp-entry-ic">
              <Icon name="signal" size={22} />
            </div>
            <div className="sp-entry-info">
              <div className="sp-entry-title">Пространственная аудио-комната</div>
              <div className="sp-entry-sub">
                Заходи и двигайся по комнате мышкой — кого ближе, того слышно громче. Отойди в угол, чтобы
                пошептаться вдвоём.
              </div>
            </div>
            <button className="cmu-vbtn join" onClick={() => voice.joinSpatial(spatialRoomId, 'Пространственная комната')}>
              Войти
            </button>
          </div>
        )}

        {liveEvents.length > 0 && (
          <>
            <h2 className="cmu-sec">Сейчас идут</h2>
            <div className="cmu-ev-list">{liveEvents.map(renderEvent)}</div>
          </>
        )}

        <h2 className="cmu-sec">Предстоящие встречи</h2>
        {upcoming.length === 0 ? (
          <div className="cmu-empty">Запланированных встреч нет — создайте первую.</div>
        ) : (
          <div className="cmu-ev-list">{upcoming.map(renderEvent)}</div>
        )}

        <div className="cmu-sec-head">
          <h2 className="cmu-sec">Комнаты</h2>
          {canManage && (
            <button className="cmu-link" onClick={() => setRoomOpen(true)}>
              + Комната
            </button>
          )}
        </div>
        {rooms.length === 0 ? (
          <div className="cmu-empty">Голосовых комнат пока нет{canManage ? ' — создайте первую.' : '.'}</div>
        ) : (
          <div className="cmu-vlist">
            {rooms.map((c) => {
              const here = voice.voiceChannelId === c.id
              const stateMembers = data.voiceState?.[c.id] || []
              const count = here ? voice.participants.length : stateMembers.length
              const sharedScreens = here ? voice.videos.filter((video) => video.source === 'screen') : []
              const viewingScreen = sharedScreens.find((video) => video.id === viewingScreenId)
              return (
                <div className={cx('cmu-vroom', (here || stateMembers.length > 0) && 'active')} key={c.id}>
                  <div className="cmu-vroom-row">
                    <span className="cmu-vic">
                      <Icon name="headphones" size={20} />
                    </span>
                    <div className="cmu-vrow-info">
                      <div className="cmu-vrow-name">
                        <TranslatedName name={c.name} />
                      </div>
                      <div className="cmu-vrow-sub">
                        {here
                          ? `Вы в комнате · ${count} ${plural(count, 'участник', 'участника', 'участников')}`
                          : count > 0
                            ? `В комнате: ${count} ${plural(count, 'участник', 'участника', 'участников')}`
                            : 'Голосовая комната'}
                      </div>
                    </div>
                    {here ? (
                      <button className="cmu-vbtn leave" onClick={voice.leave}>
                        Выйти
                      </button>
                    ) : (
                      <button className="cmu-vbtn join" onClick={() => voice.joinChannel(c.id, c.name)}>
                        Войти
                      </button>
                    )}
                    {canManage && (
                      <div className="cmu-vroom-manage">
                        <button
                          type="button"
                          className="cmu-vroom-icon"
                          onClick={() => {
                            setEditRoomId(c.id)
                            setEditRoomName(c.name)
                            setEditRoomOpen(true)
                          }}
                          title="Переименовать комнату"
                        >
                          <Icon name="edit" size={16} />
                        </button>
                        <button
                          type="button"
                          className="cmu-vroom-icon danger"
                          onClick={() => deleteRoom(c.id, c.name)}
                          title="Удалить комнату"
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                    )}
                  </div>

                  {here && (sharedScreens.length > 0 || voice.participants.length > 0) && (
                    <div className={cx('cmu-vroom-live', viewingScreen && 'sharing')}>
                      {viewingScreen && (
                        <VoiceScreenViewer
                          videos={sharedScreens}
                          participants={voice.participants}
                          selectedVideoId={viewingScreen.id}
                          onSelectVideo={setViewingScreenId}
                          onClose={() => setViewingScreenId(null)}
                        />
                      )}
                      {voice.participants.length > 0 && <VoiceParticipants
                        rows={voice.participants.map((participant) => {
                          const profile = community.members.find((member) => member.username === participant.username) || (participant.isLocal ? user : null)
                          return {
                            participant,
                            name: participant.name || (profile ? data.nameOf(profile) : participant.username) || 'Участник',
                            profile,
                            isOwner: profile?.id === community.ownerId,
                            speaking: live.speaking.has(participant.username),
                            micMuted: participant.isLocal ? voice.muted || !!voice.micError : participant.micMuted,
                            mutedLocally: !participant.isLocal && voice.mutedUsers.has(participant.username),
                            screen: sharedScreens.find((video) => video.identity === participant.username || video.identity === participant.identity),
                          }
                        })}
                        selectedScreenId={viewingScreenId}
                        onSelectScreen={setViewingScreenId}
                        onProfile={openUserProfile}
                        onAudioMenu={setAudioMenu}
                      />}
                    </div>
                  )}

                  {!here && stateMembers.length > 0 && (
                    <div className="cmu-vparts">
                      <div className="cmu-vparts-head">
                        <span>Люди в комнате</span>
                        <b aria-label={`${stateMembers.length} участников`}>
                          {stateMembers.length}
                        </b>
                      </div>
                      <div className="cmu-vparts-list">
                        {stateMembers.map((m) => {
                          const profile = community.members.find((member) => member.username === m.username || member.id === m.userId)
                          const name = m.displayName || (profile ? data.nameOf(profile) : m.username) || 'Участник'
                          const isCommunityOwner = profile?.id === community.ownerId
                          const isYou = m.userId === user.id
                          return (
                            <div className="cmu-vpart" key={m.socketId || m.userId}>
                              {profile ? (
                                <button
                                  type="button"
                                  className="cmu-vpart-profile"
                                  aria-label={`Открыть профиль ${name}`}
                                  onClick={() => openUserProfile(profile)}
                                >
                                  <span className="cmu-vpart-avatar">
                                    <Avatar name={name} url={profile?.avatarUrl} size={40} square={false} online />
                                  </span>
                                  <span className="cmu-vpart-info">
                                    <span className="cmu-vpart-name">
                                      {name}
                                      {isCommunityOwner && <span className="cmu-vpart-owner" title="Владелец сообщества">★</span>}
                                      {isYou && <span className="cmu-vpart-you">Вы</span>}
                                    </span>
                                  </span>
                                </button>
                              ) : (
                                <div className="cmu-vpart-profile">
                                  <span className="cmu-vpart-avatar">
                                    <Avatar name={name} size={40} square={false} online />
                                  </span>
                                  <span className="cmu-vpart-info">
                                    <span className="cmu-vpart-name">{name}</span>
                                  </span>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {audioMenu && <UserAudioMenu menu={audioMenu} onClose={() => setAudioMenu(null)} />}

      {evOpen && (
        <Modal title="Новая встреча" onClose={() => setEvOpen(false)}>
          <form className="cm-form" onSubmit={createEvent}>
            <label>Название</label>
            <input autoFocus aria-label="Название встречи" value={evTitle} onChange={(e) => setEvTitle(e.target.value)} placeholder="Планёрка команды" />
            <label>Описание (необязательно)</label>
            <textarea aria-label="Описание встречи" value={evDesc} onChange={(e) => setEvDesc(e.target.value)} rows={2} placeholder="О чём встреча…" />
            <label>Когда</label>
            <input type="datetime-local" aria-label="Когда" value={evWhen} onChange={(e) => setEvWhen(e.target.value)} />
            <label>Длительность</label>
            <select aria-label="Длительность" value={evDur} onChange={(e) => setEvDur(e.target.value)}>
              <option value="15">15 минут</option>
              <option value="30">30 минут</option>
              <option value="45">45 минут</option>
              <option value="60">1 час</option>
              <option value="90">1,5 часа</option>
              <option value="120">2 часа</option>
              <option value="180">3 часа</option>
              <option value="240">4 часа</option>
              <option value="360">6 часов</option>
              <option value="480">8 часов</option>
              <option value="720">12 часов</option>
            </select>
            {rooms.length > 0 && (
              <>
                <label>Голосовая комната (необязательно)</label>
                <select value={evRoom} onChange={(e) => setEvRoom(e.target.value)}>
                  <option value="">Без комнаты</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </>
            )}
            {evErr && <div className="cm-msg err">{evErr}</div>}
            <button type="submit" className="cm-rp-btn primary cm-form-submit" disabled={busy || !evTitle.trim() || !evWhen}>
              <Icon name="bell" size={16} /> Создать встречу
            </button>
          </form>
        </Modal>
      )}

      {roomOpen && <CreateVoiceRoomModal key={community.id} serverId={community.id} onClose={() => setRoomOpen(false)} onCreated={() => { void data.reloadServers() }} />}

      {editRoomOpen && (
        <Modal title="Переименовать голосовую комнату" onClose={() => setEditRoomOpen(false)}>
          <form className="cm-form" onSubmit={renameRoom}>
            <label>Название</label>
            <input
              key={editRoomId}
              autoFocus
              defaultValue={editRoomName}
              onChange={(e) => setEditRoomName(e.target.value)}
              placeholder="Например, Общий голос"
            />
            <button type="submit" className="cm-rp-btn primary cm-form-submit" disabled={busy || !editRoomName.trim()}>
              <Icon name="edit" size={16} /> Сохранить изменения
            </button>
          </form>
        </Modal>
      )}
    </CmSection>
  )
}
