import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import UserAudioMenu, { type UserAudioMenuState } from '../components/ui/UserAudioMenu'
import { cx } from '../lib/ui'
import { renderPreview, formatDuration } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type PersonUser } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import { MAX_USER_VOLUME } from '../lib/audioTuning'
import type { CallVideo, CallParticipant } from '../lib/useVoice'
import CallChatPanel from './CallChatPanel'
import './call.css'


// Качество связи TarnMedia → подпись + цветовой класс
function qualityInfo(q: string | null): { label: string; cls: string } {
  if (q === 'excellent') return { label: 'Отличное', cls: 'good' }
  if (q === 'good') return { label: 'Хорошее', cls: 'good' }
  if (q === 'poor') return { label: 'Слабое', cls: 'bad' }
  return { label: '—', cls: 'ok' }
}

interface Dev {
  deviceId: string
  label: string
  kind: string
}

// Плитка участника звонка (нормализованная: и реальные участники, и «звоним»-собеседник)
interface CallTile {
  key: string
  name: string
  avatarUrl: string | null
  isLocal: boolean
  micMuted: boolean
  username: string | null
}

// Перечисление аудио/видео устройств (метки появляются после выдачи прав на микрофон)
function useDevices(active: boolean) {
  const [devs, setDevs] = useState<{ mics: Dev[]; spks: Dev[]; cams: Dev[] }>({ mics: [], spks: [], cams: [] })
  useEffect(() => {
    if (!active || !navigator.mediaDevices?.enumerateDevices) return
    let live = true
    const load = async () => {
      try {
        const all = await navigator.mediaDevices.enumerateDevices()
        if (!live) return
        const map = (d: MediaDeviceInfo): Dev => ({ deviceId: d.deviceId, label: d.label, kind: d.kind })
        setDevs({
          mics: all.filter((d) => d.kind === 'audioinput').map(map),
          spks: all.filter((d) => d.kind === 'audiooutput').map(map),
          cams: all.filter((d) => d.kind === 'videoinput').map(map),
        })
      } catch {
        /* нет доступа — оставляем пусто */
      }
    }
    load()
    navigator.mediaDevices.addEventListener?.('devicechange', load)
    return () => {
      live = false
      navigator.mediaDevices.removeEventListener?.('devicechange', load)
    }
  }, [active])
  return devs
}

// Видео-плитка: подключает медиа-дорожку TarnMedia (камера/экран) и подгоняет рамку под РЕАЛЬНЫЕ
// пропорции видео — портрет с телефона / ландшафт с компьютера. Рамка = наибольший
// прямоугольник этих пропорций, влезающий в доступную область (меряем ResizeObserver'ом);
// видео заполняет её object-fit:cover (пропорции совпадают → ни обрезки, ни чёрных полей).
function VideoTile({
  video,
  mirror,
  fullscreen,
  onFullscreenFallback,
  children,
}: {
  video: CallVideo
  mirror?: boolean
  fullscreen?: boolean
  onFullscreenFallback?: () => void
  children?: ReactNode
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const vidRef = useRef<HTMLVideoElement>(null)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const availRef = useRef({ w: 0, h: 0 })
  const arRef = useRef(0)

  useEffect(() => {
    const wrap = wrapRef.current
    const el = vidRef.current
    if (!wrap || !el) return
    video.track.attach(el)
    const recompute = () => {
      const { w: aw, h: ah } = availRef.current
      const ar = arRef.current
      if (!aw || !ah || !ar) return
      const availR = aw / ah
      // если видео «шире» области — упираемся в её ширину, иначе — в высоту
      const [w, h] = ar >= availR ? [aw, aw / ar] : [ah * ar, ah]
      setBox({ w: Math.round(w), h: Math.round(h) })
    }
    const onMeta = () => {
      if (el.videoWidth && el.videoHeight) {
        arRef.current = el.videoWidth / el.videoHeight
        recompute()
      }
    }
    el.addEventListener('loadedmetadata', onMeta)
    el.addEventListener('resize', onMeta) // смена ориентации/разрешения дорожки на лету
    onMeta()
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect
      availRef.current = { w: r.width, h: r.height }
      recompute()
    })
    ro.observe(wrap)
    return () => {
      el.removeEventListener('loadedmetadata', onMeta)
      el.removeEventListener('resize', onMeta)
      ro.disconnect()
      video.track.detach(el)
    }
  }, [video])

  return (
    <div className="cs-vfit" ref={wrapRef}>
      <div className="cs-vframe" ref={frameRef} style={box ? { width: box.w, height: box.h } : undefined}>
        <video ref={vidRef} className={cx('cs-tile-video', mirror && 'mirror')} autoPlay playsInline muted />
        {children}
        {fullscreen && (
          <button
            type="button"
            className="cs-video-fullscreen"
            aria-label="Открыть демонстрацию во весь экран"
            title="Во весь экран"
            onClick={(event) => {
              event.stopPropagation()
              const frame = frameRef.current
              if (frame?.requestFullscreen) {
                frame.requestFullscreen().catch(() => onFullscreenFallback?.())
                return
              }
              const mobileVideo = vidRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
              if (mobileVideo?.webkitEnterFullscreen) mobileVideo.webkitEnterFullscreen()
              else onFullscreenFallback?.()
            }}
          >
            <Icon name="maximize" size={18} />
          </button>
        )}
      </div>
    </div>
  )
}

export default function CallScreen() {
  const v = useVoiceCtx()
  const { user } = useAppCtx()
  const data = useAppData()
  const { nameOf, conversations, online, lastSeenLabel, unreadDms } = data
  const isMobile = useIsMobile()
  const nav = useNavigate()
  const location = useLocation()
  const routeRef = useRef(location.pathname)
  const [addOpen, setAddOpen] = useState(false)
  const [deviceMenu, setDeviceMenu] = useState<null | 'mic' | 'cam'>(null)
  const [sheetOpen, setSheetOpen] = useState(false) // мобильная шторка устройств
  const [chatOpen, setChatOpen] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null) // раскрытый на весь экран участник
  const [paramsOpen, setParamsOpen] = useState(false) // выезжающие «Параметры звонка» на узком окне
  const [audioMenu, setAudioMenu] = useState<UserAudioMenuState | null>(null) // правый клик по участнику
  const devices = useDevices(!!v.callPeer)

  // Звонок продолжает работать в фоне, но при переходе по верхней навигации
  // полноэкранный слой сворачивается и больше не перекрывает выбранный раздел.
  useEffect(() => {
    const routeChanged = routeRef.current !== location.pathname
    routeRef.current = location.pathname
    if (!routeChanged || !v.callExpanded) return
    setChatOpen(false)
    v.setCallExpanded(false)
  }, [location.pathname, v.callExpanded, v.setCallExpanded])

  // Когда окно снова широкое — правая панель видна сама, выезжающее окно закрываем
  useEffect(() => {
    if (!paramsOpen) return
    const mq = window.matchMedia('(min-width: 901px)')
    if (mq.matches) {
      setParamsOpen(false)
      return
    }
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setParamsOpen(false)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [paramsOpen])

  if (!v.callPeer || !v.callExpanded) return null
  const peer = v.callPeer
  const active = v.callStatus === 'active'

  const q = qualityInfo(v.quality as string | null)
  const goodLink = q.cls === 'bad' ? 'Связь слабая' : 'Связь хорошая'

  const inCall = new Set(v.participants.map((p) => p.username))
  const addable = data.friends.filter((f) => !inCall.has(f.username))

  function minimizeTo(path: string) {
    v.setCallExpanded(false)
    nav(path)
  }

  // Правый клик по чужому участнику (плитка/панель) — меню громкости и локального мьюта
  function openAudioMenu(e: ReactMouseEvent, username: string | null, name: string, isLocal: boolean) {
    if (isLocal || !username) return
    e.preventDefault()
    setAudioMenu({ username, name, x: e.clientX, y: e.clientY })
  }

  // Список участников для правой панели (гарантируем, что собеседник есть даже до соединения)
  const roster: CallParticipant[] = v.participants.length
    ? v.participants
    : [
        { identity: 'me', username: user.username, name: user.displayName || user.username, avatarUrl: user.avatarUrl ?? null, isLocal: true, micMuted: v.muted },
      ]
  const peerInRoster = roster.some((p) => !p.isLocal)

  // Единая сетка звонка: ВСЕ участники (включая себя) — равными блоками по центру.
  // Если собеседник ещё не в комнате (идёт дозвон) — добавляем его плиткой-«звоним».
  const tiles: CallTile[] = roster.map((p) => ({
    key: p.identity,
    name: p.name,
    avatarUrl: p.avatarUrl,
    isLocal: p.isLocal,
    micMuted: p.micMuted,
    username: p.username,
  }))
  if (!peerInRoster) {
    tiles.push({ key: 'peer', name: nameOf(peer), avatarUrl: peer.avatarUrl ?? null, isLocal: false, micMuted: false, username: null })
  }
  const callLabel = tiles.length > 2 ? `Групповой · ${tiles.length}` : 'Личный звонок'
  const chatUnread = unreadDms[peer.id] || 0
  const chatAriaLabel = chatUnread > 0
    ? `Чат, ${chatUnread} непрочитанных сообщений`
    : 'Чат'
  const chatBadge = chatUnread > 0
    ? <span className="cs-chat-badge" aria-hidden="true">{chatUnread > 99 ? '99+' : chatUnread}</span>
    : null

  // Видео конкретного участника (по username; экран приоритетнее камеры)
  const videoForUser = (username: string | null): CallVideo | null => {
    if (!username) return null
    const vids = v.videos.filter((x) => x.identity === username)
    return vids.find((x) => x.source === 'screen') || vids.find((x) => x.source === 'camera') || null
  }

  // Раскладка сетки: колонки/строки и размер аватара подгоняем под число плиток
  const n = tiles.length
  const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(n))))
  const rows = Math.ceil(n / cols)
  const tileAvatar = Math.round((cols <= 1 ? 110 : cols === 2 ? 92 : cols === 3 ? 74 : 58) * (isMobile ? 0.8 : 1))
  // Плитки ограничиваем по размеру и центрируем (не растягиваем на всю сцену), мельче с ростом числа
  const tileMax = Math.round((n <= 2 ? 320 : n <= 4 ? 260 : n <= 6 ? 210 : n <= 9 ? 170 : 140) * (isMobile ? 0.82 : 1))
  const tileH = Math.round(tileMax * 0.68)

  // Фокус: раскрытая на весь экран плитка (клик по участнику). Если её участник вышел —
  // focusedTile станет null и покажется сетка.
  const focusedTile = focusKey ? tiles.find((t) => t.key === focusKey) ?? null : null

  // ---- маленькие переиспользуемые куски ----
  const deviceMenuEl = (kind: 'mic' | 'cam') => {
    const list = kind === 'mic' ? devices.mics : devices.cams
    const cur = kind === 'mic' ? v.micId : v.camId
    const set = kind === 'mic' ? v.setMicId : v.setCamId
    return (
      <>
        <div className="cs-devmenu-backdrop" onClick={() => setDeviceMenu(null)} />
        <div className="cs-devmenu">
          {list.length === 0 && <div className="cs-devmenu-empty">Устройства не найдены</div>}
          {list.map((d, i) => (
            <button
              key={d.deviceId || i}
              className={cx('cs-devmenu-item', (cur === d.deviceId || (!cur && i === 0)) && 'active')}
              onClick={() => {
                set(d.deviceId)
                setDeviceMenu(null)
              }}
            >
              {d.label || `${kind === 'mic' ? 'Микрофон' : 'Камера'} ${i + 1}`}
            </button>
          ))}
        </div>
      </>
    )
  }

  // Плитка участника: видео (камера/экран) или аватар, имя + индикатор мьюта.
  // Клик — развернуть на весь экран (фокус) либо свернуть обратно (если уже раскрыт).
  const renderTile = (t: CallTile, variant: 'grid' | 'strip' | 'focus') => {
    const vid = videoForUser(t.username)
    const big = variant === 'focus'
    const av = big ? (isMobile ? 132 : 168) : variant === 'strip' ? 34 : tileAvatar
    const label = t.isLocal ? 'Вы' : vid?.source === 'screen' ? `${t.name} · экран` : t.name
    // подпись (имя + индикатор мьюта). У видео — внутри рамки (чтобы «обнимала» кадр),
    // у аватара — прямо в плитке.
    const bar = (
      <span className="cs-tile-bar">
        {t.micMuted && (
          <span className="cs-tile-mute">
            <Icon name="mic-off" size={13} />
          </span>
        )}
        {!t.isLocal && t.username && v.mutedUsers.has(t.username) && (
          <span className="cs-tile-mute">
            <Icon name="deafen" size={13} />
          </span>
        )}
        <span className="cs-tile-name">{label}</span>
      </span>
    )
    return (
      <div
        key={t.key}
        role="button"
        tabIndex={0}
        className={cx(
          'cs-tile',
          big && 'focus',
          variant === 'strip' && 'strip',
          t.isLocal && 'self',
          vid ? 'hasvideo' : 'novideo',
          t.username && v.speaking.has(t.username) && 'speaking'
        )}
        onClick={() => setFocusKey(big ? null : t.key)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setFocusKey(big ? null : t.key)
          }
        }}
        onContextMenu={(e) => openAudioMenu(e, t.username, t.name, t.isLocal)}
        title={big ? 'Свернуть' : 'Развернуть на весь экран'}
      >
        {vid ? (
          <VideoTile
            video={vid}
            mirror={t.isLocal && vid.source === 'camera'}
            fullscreen={vid.source === 'screen'}
            onFullscreenFallback={() => setFocusKey(t.key)}
          >
            {bar}
          </VideoTile>
        ) : (
          <>
            <span className="cs-tile-av">
              <Avatar name={t.name} url={t.avatarUrl} size={av} />
            </span>
            {bar}
          </>
        )}
      </div>
    )
  }

  // Сцена: единая сетка участников / раскрытый на весь экран участник (фокус).
  const stage = (
    <div className="cs-stage">
      <div className="cs-status-row">
        <span className={cx('cs-pill', q.cls === 'bad' && 'warn')}>
          <span className="cs-dot" /> {goodLink}
        </span>
        <span className="cs-pill ghost">
          <Icon name="eq" size={16} className="cs-eq" /> {active ? 'Созвон идёт' : 'Звоним…'}
        </span>
      </div>

      {focusedTile ? (
        <div className="cs-focus">
          {renderTile(focusedTile, 'focus')}
          {tiles.length > 1 && (
            <div className="cs-strip">
              {tiles.filter((t) => t.key !== focusedTile.key).map((t) => renderTile(t, 'strip'))}
            </div>
          )}
        </div>
      ) : (
        <div
          className="cs-gallery"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, ${tileMax}px))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, ${tileH}px))`,
          }}
        >
          {tiles.map((t) => renderTile(t, 'grid'))}
        </div>
      )}

      {v.feedbackGuard && (
        <div className="cs-feedback-warn" role="status">
          <Icon name="mic-off" size={16} />
          <span>
            Похоже на акустическую заводку — звук приглушён. Наденьте наушники
            или отключите микрофон на одном из устройств.
          </span>
        </div>
      )}

      {/* меню участника (правый клик) — в stage, т.к. он общий для мобильной и десктопной вёрстки */}
      {audioMenu && <UserAudioMenu menu={audioMenu} onClose={() => setAudioMenu(null)} />}
    </div>
  )

  // Кнопки нижней панели
  const ctlMic = (
    <div className="cs-ctl-wrap">
      <button className={cx('cs-ctl', v.muted && 'off')} onClick={v.toggleMute} disabled={v.micError}>
        <Icon name={v.muted || v.micError ? 'mic-off' : 'mic'} size={22} />
      </button>
      <button className="cs-ctl-caret" onClick={() => setDeviceMenu(deviceMenu === 'mic' ? null : 'mic')}>
        Микрофон <Icon name="chevron" size={12} />
      </button>
      {deviceMenu === 'mic' && deviceMenuEl('mic')}
    </div>
  )
  const ctlCam = (
    <div className="cs-ctl-wrap">
      <button className={cx('cs-ctl', v.cameraOn && 'accent')} onClick={v.toggleCamera}>
        <Icon name={v.cameraOn ? 'video' : 'video-off'} size={22} />
      </button>
      <button className="cs-ctl-caret" onClick={() => setDeviceMenu(deviceMenu === 'cam' ? null : 'cam')}>
        Камера <Icon name="chevron" size={12} />
      </button>
      {deviceMenu === 'cam' && deviceMenuEl('cam')}
    </div>
  )
  const ctlScreen = (
    <div className="cs-ctl-wrap">
      <button className={cx('cs-ctl', v.screenOn && 'accent')} onClick={v.toggleScreen}>
        <Icon name="screen" size={22} />
      </button>
      <span className="cs-ctl-label">Демонстрация</span>
    </div>
  )
  const ctlHangup = (
    <div className="cs-ctl-wrap">
      <button className="cs-ctl danger" onClick={v.hangUp}>
        <Icon name="phone" size={22} />
      </button>
      <span className="cs-ctl-label">Завершить</span>
    </div>
  )

  // ============ МОБИЛКА ============
  if (isMobile) {
    return (
      <div className="cs-root cs-mobile">
        <header className="cs-mhead">
          <button className="cs-mback" onClick={() => minimizeTo('/messages')}>
            <Icon name="chevron-left" size={20} />
            <span>Сообщения</span>
          </button>
          <div className="cs-mhead-peer">
            <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={36} online />
            <div className="cs-mhead-meta">
              <span className="cs-badge">{callLabel}</span>
              <span className="cs-mhead-time">{active ? formatDuration(v.callSeconds) : 'Звоним…'}</span>
            </div>
          </div>
          <div className="cs-mhead-actions">
            <button
              className={cx('cs-iconbtn cs-chat-trigger', chatOpen && 'active')}
              onClick={() => setChatOpen((current) => !current)}
              title={chatAriaLabel}
              aria-label={chatAriaLabel}
              aria-expanded={chatOpen}
            >
              <Icon name="chat" size={18} />
              {chatBadge}
            </button>
            <button className="cs-iconbtn" onClick={() => setSheetOpen(true)} title="Настройки звонка">
              <Icon name="gear" size={18} />
            </button>
          </div>
        </header>

        {stage}

        <div className="cs-mctls">
          {ctlMic}
          {ctlCam}
          {ctlScreen}
          <div className="cs-ctl-wrap">
            <button className={cx('cs-ctl', v.deafened && 'off')} onClick={v.toggleDeafen}>
              <Icon name={v.deafened ? 'deafen' : 'speaker'} size={22} />
            </button>
            <span className="cs-ctl-label">Динамик</span>
          </div>
          {ctlHangup}
        </div>

        {sheetOpen && (
          <div className="cs-sheet-overlay" onClick={() => setSheetOpen(false)}>
            <div className="cs-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="cs-sheet-grab" />
              <div className="cs-sheet-title">Устройства</div>
              <DeviceSelect label="Микрофон" icon="mic" devs={devices.mics} value={v.micId} onChange={v.setMicId} />
              <DeviceSelect label="Динамик" icon="speaker" devs={devices.spks} value={v.spkId} onChange={v.setSpkId} />
              <DeviceSelect label="Камера" icon="video" devs={devices.cams} value={v.camId} onChange={v.setCamId} />
            </div>
          </div>
        )}

        {addOpen && <AddToCall addable={addable} nameOf={nameOf} onPick={(f) => { v.inviteToCall(f); setAddOpen(false) }} onClose={() => setAddOpen(false)} />}
        <CallChatPanel peer={peer} open={chatOpen} onClose={() => setChatOpen(false)} />
      </div>
    )
  }

  // Содержимое «Параметры звонка» — переиспользуем в правой панели (широкое окно)
  // и в выезжающем окне по кнопке (узкое окно, где панель скрыта медиазапросом).
  const paramsContent = (
    <>
      <div className="cs-sec-h">
        Участники <span>({roster.length})</span>
      </div>
      <div className="cs-roster">
        {roster.map((p) => {
          const vol = Math.round((v.volumes[p.username] ?? 1) * 100)
          return (
            <div
              className="cs-rrow"
              key={p.identity}
              onContextMenu={(e) => openAudioMenu(e, p.username, p.name, p.isLocal)}
            >
              <Avatar name={p.name} url={p.avatarUrl} size={36} online={p.isLocal || online.has(peer.id)} />
              <div className="cs-rrow-info">
                <div className="cs-rrow-name">
                  {p.name}
                  {p.isLocal && <span className="cs-you">(вы)</span>}
                  {p.isLocal && user.isAdmin && <span className="cs-admin">ADMIN</span>}
                </div>
                {p.isLocal ? (
                  <div className="cs-rrow-sub">Вы</div>
                ) : (
                  <div className="cs-rrow-vol">
                    <Icon name="speaker" size={14} />
                    <input
                      type="range"
                      min={0}
                      max={MAX_USER_VOLUME * 100}
                      step={5}
                      value={vol}
                      onChange={(e) => v.setUserVolume(p.username, Number(e.target.value) / 100)}
                    />
                    <b>{vol}%</b>
                  </div>
                )}
              </div>
            </div>
          )
        })}
        {!peerInRoster && (
          <div className="cs-rrow">
            <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={36} online={online.has(peer.id)} />
            <div className="cs-rrow-info">
              <div className="cs-rrow-name">{nameOf(peer)}</div>
              <div className="cs-rrow-sub">{online.has(peer.id) ? 'звоним…' : lastSeenLabel(peer.id, peer.lastSeenAt)}</div>
            </div>
          </div>
        )}
      </div>

      <div className="cs-sec-h">Устройства</div>
      <DeviceSelect label="Микрофон" icon="mic" devs={devices.mics} value={v.micId} onChange={v.setMicId} />
      <DeviceSelect label="Камера" icon="video" devs={devices.cams} value={v.camId} onChange={v.setCamId} />

      <div className="cs-sec-h">Качество связи</div>
      <div className="cs-quality">
        <Icon name="signal" size={22} className={cx('cs-q-ic', q.cls)} />
        <div className="cs-q-info">
          <div className={cx('cs-q-label', q.cls)}>{active ? q.label : '—'}</div>
          <div className="cs-q-sub">{v.ping != null ? `Пинг: ${v.ping} мс` : 'Измеряем…'}</div>
        </div>
      </div>
      <div className="cs-tip">
        <Icon name="bell" size={15} /> Совет: для лучшего качества используйте проводное подключение.
      </div>
    </>
  )

  // ============ ДЕСКТОП ============
  return (
    <div className="cs-root cs-desktop">
      {/* левая колонка — диалоги */}
      <aside className="cs-side">
        <button className="cs-side-back" onClick={() => minimizeTo(`/messages/${peer.id}`)}>
          <Icon name="chevron-left" size={16} /> К диалогу
        </button>
        <div className="cs-side-list">
          {conversations.map((c) => (
            <button
              key={c.user.id}
              className={cx('cs-convo', c.user.id === peer.id && 'active')}
              onClick={() => minimizeTo(`/messages/${c.user.id}`)}
            >
              <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={40} online={online.has(c.user.id)} />
              <div className="cs-convo-info">
                <span className="cs-convo-name">{nameOf(c.user)}</span>
                <span className="cs-convo-sub">
                  {c.user.id === peer.id ? 'Личный звонок' : c.lastContent ? renderPreview(c.lastContent, c.user.id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType })}
                </span>
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* центр — сцена */}
      <main className="cs-center">
        <header className="cs-chead">
          <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={44} online />
          <div className="cs-chead-meta">
            <div className="cs-chead-top">
              <span className="cs-chead-name">{nameOf(peer)}</span>
              <span className="cs-badge">{callLabel}</span>
            </div>
            <div className="cs-chead-sub">
              {active ? 'Созвон идёт' : 'Звоним…'} <span className="cs-dotsep">•</span> {active ? formatDuration(v.callSeconds) : ''}
              <Icon name="signal" size={15} className={cx('cs-chead-signal', q.cls)} />
            </div>
          </div>
          <div className="cs-chead-actions">
            <button
              className={cx('cs-iconbtn cs-chat-trigger', chatOpen && 'active')}
              onClick={() => setChatOpen((current) => !current)}
              title={chatAriaLabel}
              aria-label={chatAriaLabel}
              aria-expanded={chatOpen}
            >
              <Icon name="chat" size={18} />
              {chatBadge}
            </button>
            <button className="cs-iconbtn" onClick={() => setAddOpen(true)} title="Добавить в звонок">
              <Icon name="user-plus" size={18} />
            </button>
            <button
              className="cs-iconbtn cs-params-toggle"
              onClick={() => setParamsOpen(true)}
              title="Параметры звонка"
            >
              <Icon name="sliders" size={18} />
            </button>
          </div>
        </header>

        {stage}

        <div className="cs-dctls">
          {ctlMic}
          {ctlCam}
          {ctlScreen}
          <div className="cs-ctl-wrap">
            <button
              className={cx('cs-ctl cs-chat-trigger', chatOpen && 'accent')}
              onClick={() => setChatOpen((current) => !current)}
              aria-label={chatAriaLabel}
              aria-expanded={chatOpen}
            >
              <Icon name="chat" size={22} />
              {chatBadge}
            </button>
            <span className="cs-ctl-label">Чат</span>
          </div>
          {ctlHangup}
        </div>
      </main>

      {/* правая панель — параметры звонка (на узком окне прячется, открывается кнопкой ниже) */}
      <aside className="cs-params">
        <div className="cs-params-title">Параметры звонка</div>
        {paramsContent}
      </aside>

      {/* Выезжающее окно параметров — для узкого окна, где правая панель скрыта */}
      {paramsOpen && (
        <div className="cs-pd-overlay" onClick={() => setParamsOpen(false)}>
          <aside className="cs-pd" onClick={(e) => e.stopPropagation()}>
            <div className="cs-pd-head">
              <span className="cs-params-title">Параметры звонка</span>
              <button className="cs-pd-close" onClick={() => setParamsOpen(false)} aria-label="Закрыть">
                <Icon name="close" size={18} />
              </button>
            </div>
            {paramsContent}
          </aside>
        </div>
      )}

      {addOpen && <AddToCall addable={addable} nameOf={nameOf} onPick={(f) => { v.inviteToCall(f); setAddOpen(false) }} onClose={() => setAddOpen(false)} />}
      <CallChatPanel peer={peer} open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
  )
}

// Выпадающий выбор устройства (правая панель / мобильная шторка) — кастомный дропдаун
// в стиле дизайна: нативный <select> рисуется ОС, не вписывается и без анимации.
// Меню раскрывается В ПОТОКЕ (толкает контент вниз) — надёжно в прокручиваемой
// панели (overflow:auto обрезал бы абсолютную выпадашку) и в нижней шторке.
function DeviceSelect({
  label,
  icon,
  devs,
  value,
  onChange,
}: {
  label: string
  icon: string
  devs: Dev[]
  value: string
  onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const idx = devs.findIndex((d) => d.deviceId === value)
  const curIdx = idx >= 0 ? idx : 0
  const current = devs[curIdx]
  const currentLabel = current ? current.label || `${label} ${curIdx + 1}` : 'По умолчанию'

  return (
    <div className={cx('cs-dev', open && 'open')} ref={ref}>
      <button type="button" className="cs-dev-head" onClick={() => setOpen((o) => !o)}>
        <span className="cs-dev-ic">
          <Icon name={icon} size={18} />
        </span>
        <span className="cs-dev-body">
          <span className="cs-dev-label">{label}</span>
          <span className="cs-dev-cur">{currentLabel}</span>
        </span>
        <Icon name="chevron" size={16} className="cs-dev-caret" />
      </button>
      {open && (
        <div className="cs-dev-menu">
          {devs.length === 0 && <div className="cs-devmenu-empty">Устройства не найдены</div>}
          {devs.map((d, i) => (
            <button
              key={d.deviceId || i}
              type="button"
              className={cx('cs-devmenu-item', (value === d.deviceId || (!value && i === 0)) && 'active')}
              onClick={() => {
                onChange(d.deviceId)
                setOpen(false)
              }}
            >
              {d.label || `${label} ${i + 1}`}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function AddToCall({
  addable,
  nameOf,
  onPick,
  onClose,
}: {
  addable: PersonUser[]
  nameOf: (u: PersonUser) => string
  onPick: (f: PersonUser) => void
  onClose: () => void
}) {
  return (
    <Modal title="Добавить в звонок" onClose={onClose}>
      <div className="ms-new-list">
        {addable.length === 0 ? (
          <div className="ms-new-empty">Все друзья уже в звонке или их пока нет</div>
        ) : (
          addable.map((f) => (
            <button key={f.id} className="ms-new-item" onClick={() => onPick(f)}>
              <Avatar name={nameOf(f)} url={f.avatarUrl} size={36} />
              <span>{nameOf(f)}</span>
            </button>
          ))
        )}
      </div>
    </Modal>
  )
}
