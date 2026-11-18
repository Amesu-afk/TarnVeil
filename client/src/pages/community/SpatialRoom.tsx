import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import UserAudioMenu, { type UserAudioMenuState } from '../../components/ui/UserAudioMenu'
import { useUserProfile } from '../../components/ui/UserProfile'
import { cx } from '../../lib/ui'
import { useAppCtx } from '../../app/AppContext'
import { useVoiceCtx, useVoiceLive } from '../../app/VoiceProvider'
import { tierOfDistance, HEAR_NEAR, HEAR_FAR, type SpatialPeer, type ProximityTier } from '../../hooks/useSpatial'
import { DeskArt, SofaArt, SpeakersArt, LibraryArt } from './spatialDecor'

const TIER_LABEL: Record<ProximityTier, string> = { near: 'слышно громко', mid: 'тише', far: 'тихо' }
const TIER_GROUP: Record<ProximityTier, string> = { near: 'Близко', mid: 'Рядом', far: 'Далеко' }
const TIER_RANGE: Record<ProximityTier, string> = { near: 'до 3 м', mid: '3–8 м', far: '8+ м' }
const REACTS = ['👍', '❤️', '😂', '🎉', '👏', '🔥']

// Ориентиры комнаты (нормированные центры зон) — чтобы писать, к чему ты ближе всего.
const LANDMARKS: { label: string; x: number; y: number }[] = [
  { label: 'у рабочего стола', x: 0.13, y: 0.26 },
  { label: 'в общем центре', x: 0.5, y: 0.24 },
  { label: 'у колонок', x: 0.85, y: 0.28 },
  { label: 'в библиотеке', x: 0.12, y: 0.82 },
]

export default function SpatialRoom() {
  const { user } = useAppCtx()
  const voice = useVoiceCtx()
  const live = useVoiceLive()
  const { openUserProfile } = useUserProfile()
  const { spatial } = voice
  const floorRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const [showRadii, setShowRadii] = useState(true)
  const [zoom, setZoom] = useState(1)
  const [isFull, setIsFull] = useState(false)
  const [reactOpen, setReactOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Меню участника (громкость + «заглушить для меня») — кнопка ⋯ или правый клик по аватару
  const [audioMenu, setAudioMenu] = useState<UserAudioMenuState | null>(null)
  const [fscale, setFscale] = useState(1) // масштаб мебели под ширину пола (чтобы не наслаивалась)
  const actorScale = Math.max(0.62, Math.pow(fscale, 1.5))

  // Подгоняем размер мебели под фактическую ширину пола — на узком экране она не «налезает».
  useEffect(() => {
    const el = floorRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setFscale(Math.max(0.72, Math.min(1, el.clientWidth / 760)))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Координаты курсора → нормированные [0..1], с поправкой на зум (мир масштабируется от центра).
  function posFromEvent(e: ReactPointerEvent): { x: number; y: number } {
    const r = floorRef.current!.getBoundingClientRect()
    const rawX = (e.clientX - r.left) / r.width
    const rawY = (e.clientY - r.top) / r.height
    return { x: 0.5 + (rawX - 0.5) / zoom, y: 0.5 + (rawY - 0.5) / zoom }
  }
  function onPointerDown(e: ReactPointerEvent) {
    dragging.current = true
    floorRef.current?.setPointerCapture(e.pointerId)
    const p = posFromEvent(e)
    spatial.moveMe(p.x, p.y)
  }
  function onPointerMove(e: ReactPointerEvent) {
    if (!dragging.current) return
    const p = posFromEvent(e)
    spatial.moveMe(p.x, p.y)
  }
  function onPointerUp(e: ReactPointerEvent) {
    dragging.current = false
    floorRef.current?.releasePointerCapture(e.pointerId)
  }

  // Полноэкранный режим (Fullscreen API) — на саму сцену комнаты.
  useEffect(() => {
    const onFs = () => setIsFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])
  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else stageRef.current?.requestFullscreen?.().catch(() => {})
  }

  const stop = (e: ReactPointerEvent) => e.stopPropagation() // не начинать перетаскивание с интерактивных элементов

  const ranked = spatial.peers
    .map((p) => ({ peer: p, d: Math.hypot(p.x - spatial.myPos.x, p.y - spatial.myPos.y) }))
    .sort((a, b) => a.d - b.d)
  const groups: Record<ProximityTier, { peer: SpatialPeer; d: number }[]> = { near: [], mid: [], far: [] }
  for (const r of ranked) groups[tierOfDistance(r.d)].push(r)

  const participantCount = spatial.peers.length + 1
  // Ближайший ориентир к моей позиции (а не всегда «тихий угол»).
  const myLandmark = LANDMARKS.reduce((best, l) =>
    Math.hypot(spatial.myPos.x - l.x, spatial.myPos.y - l.y) < Math.hypot(spatial.myPos.x - best.x, spatial.myPos.y - best.y)
      ? l
      : best
  )
  // Если рядом кто-то есть — добавим «рядом …»; иначе просто ориентир.
  const closePeer = ranked.find((r) => r.d < 0.2)?.peer.name
  const statusText = closePeer ? `Вы ${myLandmark.label} · рядом ${closePeer}` : `Вы ${myLandmark.label}`

  function avatarNode(p: SpatialPeer, d: number) {
    const tier = tierOfDistance(d)
    const speaking = live.speaking.has(p.username)
    const opacity = tier === 'near' ? 1 : tier === 'mid' ? 0.78 : 0.52
    return (
      <div
        key={p.userId}
        className={cx('sp-actor', speaking && 'speaking', `sp-${tier}`)}
        style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, opacity }}
        title={`${p.name} · ${TIER_LABEL[tier]}`}
        role="button"
        tabIndex={0}
        onPointerDown={stop}
        onClick={(event) => {
          event.stopPropagation()
          openUserProfile({ id: p.userId, username: p.username, displayName: p.name, avatarUrl: p.avatarUrl })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openUserProfile({ id: p.userId, username: p.username, displayName: p.name, avatarUrl: p.avatarUrl })
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setAudioMenu({ username: p.username, name: p.name, x: e.clientX, y: e.clientY })
        }}
      >
        <Avatar name={p.name} url={p.avatarUrl} size={46} />
        <span className="sp-actor-name">{p.name}</span>
        <span className={cx('sp-actor-note', `sp-${tier}`)}>{TIER_LABEL[tier]}</span>
        {voice.mutedUsers.has(p.username) && <Icon name="deafen" size={13} className="sp-actor-mute" />}
        <button
          className="sp-actor-more"
          onPointerDown={stop}
          onClick={(e) => {
            e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            setAudioMenu({ username: p.username, name: p.name, x: r.left, y: r.bottom + 6 })
          }}
          title="Громкость и звук"
        >
          <Icon name="dots" size={15} />
        </button>
      </div>
    )
  }

  return (
    <div className="sp-wrap sp-room">
      <div className="sp-main">
        <section className="sp-stage" aria-label="Пространственная аудио-комната" ref={stageRef}>
          <div
            className="sp-floor"
            ref={floorRef}
            style={{ '--sp-fscale': fscale, '--sp-actor-scale': actorScale } as CSSProperties}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <div className="sp-world" style={{ transform: `scale(${zoom})` }}>
              <div className="sp-zone sp-zone-desk">
                <span className="sp-zone-art" aria-hidden="true">
                  <DeskArt />
                </span>
                <span className="sp-zone-label">Рабочий стол</span>
              </div>
              <div className="sp-zone sp-zone-center">
                <span className="sp-zone-art" aria-hidden="true">
                  <SofaArt />
                </span>
                <span className="sp-zone-label">Общий центр</span>
              </div>
              <div className="sp-zone sp-zone-music">
                <span className="sp-zone-art" aria-hidden="true">
                  <SpeakersArt />
                </span>
                <span className="sp-zone-label">Музыка</span>
              </div>
              <div className="sp-zone sp-zone-quiet">
                <span className="sp-zone-art" aria-hidden="true">
                  <LibraryArt />
                </span>
                <span className="sp-zone-label">Библиотека</span>
              </div>

              {showRadii && (
                <>
                  <div
                    className="sp-radius far"
                    style={{ left: `${spatial.myPos.x * 100}%`, top: `${spatial.myPos.y * 100}%`, width: `${HEAR_FAR * 200}%`, height: `${HEAR_FAR * 200}%` }}
                  />
                  <div
                    className="sp-radius near"
                    style={{ left: `${spatial.myPos.x * 100}%`, top: `${spatial.myPos.y * 100}%`, width: `${HEAR_NEAR * 200}%`, height: `${HEAR_NEAR * 200}%` }}
                  />
                </>
              )}

              {ranked.map((r) => avatarNode(r.peer, r.d))}

              <div
                className={cx('sp-actor', 'me', live.speaking.has(user.username) && 'speaking', voice.muted && 'muted')}
                style={{ left: `${spatial.myPos.x * 100}%`, top: `${spatial.myPos.y * 100}%` }}
                title="Вы"
                role="button"
                tabIndex={0}
                onPointerDown={stop}
                onClick={(event) => {
                  event.stopPropagation()
                  openUserProfile(user)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    openUserProfile(user)
                  }
                }}
              >
                <Avatar name={user.displayName || user.username} url={user.avatarUrl} size={52} />
                <span className="sp-actor-name">Вы</span>
                {voice.muted && <Icon name="mic-off" size={13} className="sp-actor-mute" />}
              </div>

              {/* всплывающие реакции над аватарами */}
              {spatial.reactions.map((r) => {
                const pos = r.userId === user.id ? spatial.myPos : spatial.peers.find((p) => p.userId === r.userId)
                if (!pos) return null
                return (
                  <span key={r.id} className="sp-reaction" style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}>
                    {r.emoji}
                  </span>
                )
              })}
            </div>

            <div className="sp-zoom" onPointerDown={stop}>
              <button onClick={() => setZoom((z) => Math.min(1.8, +(z + 0.2).toFixed(2)))} title="Приблизить" aria-label="Приблизить">
                +
              </button>
              <button onClick={() => setZoom((z) => Math.max(1, +(z - 0.2).toFixed(2)))} title="Отдалить" aria-label="Отдалить">
                −
              </button>
              <button onClick={toggleFull} title={isFull ? 'Свернуть' : 'Во весь экран'} aria-label="Во весь экран">
                <Icon name="screen" size={16} />
              </button>
            </div>

            <div className="sp-minimap" aria-hidden="true">
              <span style={{ left: `${spatial.myPos.x * 100}%`, top: `${spatial.myPos.y * 100}%` }} />
              {ranked.slice(0, 8).map(({ peer }) => (
                <span key={peer.userId} style={{ left: `${peer.x * 100}%`, top: `${peer.y * 100}%` }} />
              ))}
              <i />
            </div>

            <div className="sp-hint">
              <Icon name="signal" size={14} /> Нажмите или перетащите себя
            </div>
          </div>

          <div className="sp-controls">
            <div className="sp-status-pill">
              <span className="sp-status-ic">
                <Icon name="user-plus" size={18} />
              </span>
              <div>
                <b>{statusText}</b>
                <span>Пространственная комната</span>
              </div>
              <Icon name="signal" size={16} className="sp-status-signal" />
            </div>

            <div className="sp-controlbar">
              <button className={cx('sp-ctl', voice.muted && 'off')} onClick={voice.toggleMute} title={voice.muted ? 'Включить микрофон' : 'Выключить микрофон'}>
                <Icon name={voice.muted ? 'mic-off' : 'mic'} size={20} />
                <span className="sp-ctl-label">Микрофон</span>
              </button>
              <button className={cx('sp-ctl', voice.cameraOn && 'active')} onClick={voice.toggleCamera} title={voice.cameraOn ? 'Выключить камеру' : 'Включить камеру'}>
                <Icon name={voice.cameraOn ? 'video' : 'video-off'} size={20} />
                <span className="sp-ctl-label">Камера</span>
              </button>
              <button className={cx('sp-ctl', 'primary', voice.screenOn && 'active')} onClick={voice.toggleScreen} title={voice.screenOn ? 'Остановить демонстрацию' : 'Демонстрация экрана'}>
                <Icon name="screen" size={20} />
                <span className="sp-ctl-label">Демонстрация</span>
              </button>
              <div className="sp-react-wrap">
                <button className={cx('sp-ctl', reactOpen && 'active')} type="button" title="Реакция" onClick={() => setReactOpen((o) => !o)}>
                  <Icon name="smile" size={20} />
                  <span className="sp-ctl-label">Реакция</span>
                </button>
                {reactOpen && (
                  <div className="sp-reactpicker">
                    {REACTS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          spatial.sendReaction(em)
                          setReactOpen(false)
                        }}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button className="sp-ctl leave" onClick={voice.leave} title="Выйти из комнаты">
                <Icon name="phone" size={20} />
                <span className="sp-ctl-label">Выйти</span>
              </button>
            </div>
          </div>
        </section>

        <aside className="sp-side">
          <section className="sp-panel sp-nearby-panel">
            <div className="sp-side-title">
              Кто рядом <Icon name="eq" size={19} />
            </div>
            {spatial.peers.length === 0 ? (
              <div className="sp-side-empty">Пока вы один в комнате. Позовите друзей</div>
            ) : (
              (['near', 'mid', 'far'] as ProximityTier[]).map((tier) =>
                groups[tier].length === 0 ? null : (
                  <div className="sp-grp" key={tier}>
                    <div className={cx('sp-grp-head', `sp-${tier}`)}>
                      {TIER_GROUP[tier]} ({TIER_RANGE[tier]})
                    </div>
                    {groups[tier].map(({ peer }) => (
                      <div
                        className="sp-grp-row"
                        key={peer.userId}
                        role="button"
                        tabIndex={0}
                        onClick={() => openUserProfile({ id: peer.userId, username: peer.username, displayName: peer.name, avatarUrl: peer.avatarUrl })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            openUserProfile({ id: peer.userId, username: peer.username, displayName: peer.name, avatarUrl: peer.avatarUrl })
                          }
                        }}
                      >
                        <Avatar name={peer.name} url={peer.avatarUrl} size={34} />
                        <span className="sp-grp-name">{peer.name}</span>
                        <span className={cx('sp-tag', `sp-${tier}`)}>{TIER_LABEL[tier]}</span>
                        <Icon name="signal" size={18} className={cx('sp-row-signal', `sp-${tier}`)} />
                      </div>
                    ))}
                  </div>
                )
              )
            )}
          </section>

          <section className="sp-panel sp-room-panel">
            <div className="sp-side-title">Комната</div>
            <div className="sp-room-stat">
              <span>Участников в комнате</span>
              <b>{participantCount} / 50</b>
            </div>
            <div className="sp-room-stat">
              <span>Режим комнаты</span>
              <b>Пространственный звук</b>
            </div>
            <label className="sp-room-toggle">
              <span>Показывать радиусы слышимости</span>
              <input type="checkbox" checked={showRadii} onChange={(e) => setShowRadii(e.target.checked)} />
              <i />
            </label>
            <button className="sp-room-settings" type="button" onClick={() => setSettingsOpen(true)}>
              <Icon name="gear" size={20} />
              Настройки комнаты
              <Icon name="chevron-right" size={18} />
            </button>
          </section>
        </aside>
      </div>

      {audioMenu && <UserAudioMenu menu={audioMenu} onClose={() => setAudioMenu(null)} />}

      {settingsOpen && (
        <Modal title="Настройки комнаты" onClose={() => setSettingsOpen(false)} width={420}>
          <div className="sp-settings">
            <label className="sp-room-toggle">
              <span>Показывать радиусы слышимости</span>
              <input type="checkbox" checked={showRadii} onChange={(e) => setShowRadii(e.target.checked)} />
              <i />
            </label>
            <div className="sp-set-row">
              <span>Масштаб</span>
              <div className="sp-set-zoom">
                <button onClick={() => setZoom((z) => Math.max(1, +(z - 0.2).toFixed(2)))}>−</button>
                <b>{Math.round(zoom * 100)}%</b>
                <button onClick={() => setZoom((z) => Math.min(1.8, +(z + 0.2).toFixed(2)))}>+</button>
              </div>
            </div>
            <div className="sp-set-row">
              <span>Режим звука</span>
              <b>Пространственный</b>
            </div>
            <button className="sp-set-btn" onClick={() => { spatial.moveMe(0.5, 0.5); setSettingsOpen(false) }}>
              Вернуться в центр комнаты
            </button>
            <button className="sp-set-btn danger" onClick={() => { setSettingsOpen(false); voice.leave() }}>
              Выйти из комнаты
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
