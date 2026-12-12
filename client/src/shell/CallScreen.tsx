import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import UserAudioMenu, { type UserAudioMenuState } from '../components/ui/UserAudioMenu'
import { cx } from '../lib/ui'
import { formatDuration } from '../lib/format'
import ConversationPreview from '../components/chat/ConversationPreview'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type PersonUser, useLastSeenLabel } from '../app/AppData'
import { useVoiceCtx, useVoiceLive } from '../app/VoiceProvider'
import { useCallDuration } from '../hooks/useCallDuration'
import { isMobileAudioPath } from '../lib/platform/mobileAudio'
import { useIsMobile, useMediaQuery } from '../hooks/useIsMobile'
import { maxUserVolume } from '../lib/audio/audioTuning'
import {
  formatKeyLabel,
  micModeOptions,
  micToggles,
  noiseSuppressionHint,
  NOISE_MODES,
} from '../lib/audio/micControls'
import type { CallVideo, CallParticipant } from '../hooks/useVoice'
import CallChatPanel from './CallChatPanel'
import './call.css'


// Качество связи TarnMedia → подпись + цветовой класс
function qualityInfo(q: string | null): { label: string; cls: string } {
  if (q === 'excellent') return { label: 'Отличное', cls: 'good' }
  if (q === 'good') return { label: 'Хорошее', cls: 'good' }
  if (q === 'poor') return { label: 'Слабое', cls: 'bad' }
  if (q === 'lost') return { label: 'Связь потеряна', cls: 'bad' }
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
    void load()
    const onDeviceChange = () => { void load() }
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange)
    return () => {
      live = false
      navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange)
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
  onAspect,
  children,
}: {
  video: CallVideo
  mirror?: boolean
  fullscreen?: boolean
  onFullscreenFallback?: () => void
  // Пропорции источника нужны и снаружи: по ним сцена задаёт форму ячейки сетки и
  // раскрытой плитки, иначе портрет с телефона вписывается в ландшафтную коробку
  // по высоте и выходит узкой полоской.
  onAspect?: (ar: number) => void
  children?: ReactNode
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const vidRef = useRef<HTMLVideoElement>(null)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const [isFS, setIsFS] = useState(false)
  const availRef = useRef({ w: 0, h: 0 })
  const arRef = useRef(0)
  const onAspectRef = useRef(onAspect)
  useEffect(() => {
    onAspectRef.current = onAspect
  })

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
        const ar = el.videoWidth / el.videoHeight
        const changed = ar !== arRef.current
        arRef.current = ar
        recompute()
        if (changed) onAspectRef.current?.(ar)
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

  useEffect(() => {
    const onFSChange = () => {
      const frame = frameRef.current
      const fsEl = document.fullscreenElement
      setIsFS(!!(fsEl && (fsEl === frame || frame?.contains(fsEl))))
    }
    document.addEventListener('fullscreenchange', onFSChange)
    return () => document.removeEventListener('fullscreenchange', onFSChange)
  }, [])

  function toggleFullscreen(event: React.MouseEvent) {
    event.stopPropagation()
    if (document.fullscreenElement) {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {})
      }
      return
    }
    const frame = frameRef.current
    if (frame?.requestFullscreen) {
      frame.requestFullscreen().catch(() => onFullscreenFallback?.())
      return
    }
    const mobileVideo = vidRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (mobileVideo?.webkitEnterFullscreen) {
      mobileVideo.webkitEnterFullscreen()
      return
    }
    onFullscreenFallback?.()
  }

  return (
    <div className="cs-vfit" ref={wrapRef}>
      <div className="cs-vframe" ref={frameRef} style={box ? { width: box.w, height: box.h } : undefined}>
        <video ref={vidRef} className={cx('cs-tile-video', mirror && 'mirror')} autoPlay playsInline muted />
        {children}
        {fullscreen && (
          <button
            type="button"
            className="cs-video-fullscreen"
            aria-label={isFS ? 'Свернуть полноэкранный режим' : 'Открыть демонстрацию во весь экран'}
            title={isFS ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
            onClick={toggleFullscreen}
          >
            <Icon name={isFS ? 'minimize' : 'maximize'} size={18} />
          </button>
        )}
      </div>
    </div>
  )
}

// Значение focusKey «человек свернул демонстрацию обратно в сетку». Отдельное от null,
// которое означает «выбор не сделан» и разрешает автоматический разворот.
const GRID_FOCUS = '__grid__'

export default function CallScreen() {
  const v = useVoiceCtx()
  const live = useVoiceLive()
  const callSeconds = useCallDuration(v.callStartedAt)
  const { user } = useAppCtx()
  const data = useAppData()
  const lastSeenLabel = useLastSeenLabel()
  const { nameOf, conversations, online, unreadDms } = data
  const isMobile = useIsMobile()
  // Синхронно с компактной CSS-раскладкой: в низком окне фокусная плитка
  // становится заметно ниже, поэтому фиксированный большой аватар начинает
  // вылезать за её границы.
  const compactCallViewport = useMediaQuery('(max-height: 640px)')
  const landscapeCallViewport = useMediaQuery('(max-width: 768px) and (max-height: 480px) and (orientation: landscape)')
  const nav = useNavigate()
  const location = useLocation()
  const routeRef = useRef(location.pathname)
  const [addOpen, setAddOpen] = useState(false)
  const [deviceMenu, setDeviceMenu] = useState<null | 'mic' | 'cam'>(null)
  const [sheetOpen, setSheetOpen] = useState(false) // мобильная шторка устройств
  // Чат звонка держит VoiceProvider: его открывает не только эта кнопка, но и плашка
  // сообщения от собеседника (см. MessageToasts).
  const chatOpen = v.callChatOpen
  const setChatOpen = v.setCallChatOpen
  const [paramsOpen, setParamsOpen] = useState(false) // планшетный drawer параметров звонка
  const [focusKey, setFocusKey] = useState<string | null>(null) // раскрытый на весь экран участник
  // Пропорции видео каждого участника (ширина/высота), приходят из VideoTile по метаданным
  // дорожки. Нужны, чтобы ячейка сетки и раскрытая плитка принимали форму источника:
  // портрет с телефона в жёстко ландшафтной коробке превращался в узкую полоску.
  const [aspects, setAspects] = useState<Record<string, number>>({})
  // Кто говорил последним (ключ плитки). Нужен только плашке поверх трансляции.
  const [lastSpeakerKey, setLastSpeakerKey] = useState<string | null>(null)
  const [audioMenu, setAudioMenu] = useState<UserAudioMenuState | null>(null) // правый клик по участнику
  const [capturingPtt, setCapturingPtt] = useState(false) // ждём нажатие клавиши «по кнопке»
  const devices = useDevices(!!v.callPeer)
  const androidAudioPath = isMobileAudioPath()
  // Выше 100 % поднимает Web Audio, которого на мобильном пути нет.
  const volumeCeiling = maxUserVolume(!androidAudioPath) * 100
  const { callExpanded, setCallExpanded } = v

  // Звонок продолжает работать в фоне, но при переходе по верхней навигации
  // полноэкранный слой сворачивается и больше не перекрывает выбранный раздел.
  useEffect(() => {
    const routeChanged = routeRef.current !== location.pathname
    routeRef.current = location.pathname
    if (!routeChanged || !callExpanded) return
    setChatOpen(false)
    setCallExpanded(false)
  }, [callExpanded, location.pathname, setCallExpanded, setChatOpen])

  const callScreenVisible = Boolean(v.callPeer && v.callExpanded)
  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (!callScreenVisible) {
      root.classList.remove('call-screen-open')
      return
    }
    root.classList.add('call-screen-open')
    return () => root.classList.remove('call-screen-open')
  }, [callScreenVisible])

  useEffect(() => {
    if (!paramsOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setParamsOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [paramsOpen])

  // Захват клавиши «по кнопке»: следующее нажатие становится клавишей. Ожидание живёт
  // ровно столько, сколько открыта шторка (см. closeCallSettings) — иначе оно пережило бы
  // её закрытие и съело чужое нажатие посреди звонка.
  useEffect(() => {
    if (!capturingPtt || androidAudioPath) return
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      v.setVoiceTuning({ ...v.voiceTuning, pttKey: event.code })
      setCapturingPtt(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [capturingPtt, androidAudioPath, v])

  // Кто говорил последним: плашка поверх трансляции не должна прыгать между людьми,
  // когда все замолчали. Считаем по username — ключи плиток совпадают с identity.
  useEffect(() => {
    // Свой голос не считаем: плашка показывает собеседника, а не превью себя.
    const speaker = v.participants.find((p) => !p.isLocal && p.username && live.speaking.has(p.username))
    if (speaker) setLastSpeakerKey(speaker.identity)
  }, [live.speaking, v.participants])

  if (!v.callPeer || !v.callExpanded) return null
  const peer = v.callPeer
  const waiting = v.callStatus === 'waiting'
  const accepted = v.callStatus === 'active' || waiting
  const active = accepted && v.isConnected
  const callStatusLabel = active ? (waiting ? 'Ожидаем участников…' : 'Созвон идёт') : accepted
    ? (live.quality === 'lost' ? 'Переподключаемся…' : 'Подключаемся…')
    : 'Звоним…'
  // Групповой звонок: шапка, подпись и возврат ведут в ГРУППУ, а не к позвонившему.
  // Чат внутри звонка при этом недоступен — он пишет в личку, а здесь личка не та.
  const callGroup = v.callGroupId ? data.groupDms.find((g) => g.id === v.callGroupId) ?? null : null
  const headName = callGroup ? callGroup.name : nameOf(peer)
  const headAvatar = callGroup ? callGroup.avatarUrl ?? null : peer.avatarUrl
  const backPath = callGroup ? `/messages/group/${callGroup.id}` : `/messages/${peer.id}`

  const quality = v.isConnected || live.quality === 'lost' ? live.quality : null
  const q = qualityInfo(quality)
  const goodLink = q.cls === 'good' ? 'Связь хорошая' : q.cls === 'bad'
    ? (quality === 'lost' ? 'Связь потеряна' : 'Связь слабая')
    : 'Оцениваем связь…'

  const inCall = new Set(v.participants.map((p) => p.username))
  const addable = data.friends.filter((f) => !inCall.has(f.username))

  function closeCallSettings() {
    setSheetOpen(false)
    setCapturingPtt(false)
  }

  function minimizeTo(path: string) {
    v.setCallExpanded(false)
    void nav(path)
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
  if (!peerInRoster && !waiting) {
    tiles.push({ key: 'peer', name: nameOf(peer), avatarUrl: peer.avatarUrl ?? null, isLocal: false, micMuted: false, username: null })
  }
  // В групповом чате звонок групповой с самого начала, даже пока трубку взял один
  // человек: подпись «Личный звонок» там просто врала бы.
  const callLabel = v.callGroupId || tiles.length > 2 ? `Групповой · ${tiles.length}` : 'Личный звонок'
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
  const cols = landscapeCallViewport && n > 4
    ? Math.min(5, Math.ceil(n / 2))
    : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(n))))
  const rows = Math.ceil(n / cols)
  const scaleFactor = chatOpen ? (isMobile ? 0.65 : 0.72) : (isMobile ? 0.85 : 1)
  const baseMax = n <= 2 ? 380 : n <= 4 ? 290 : n <= 6 ? 230 : n <= 9 ? 180 : 140
  const tileMax = Math.round(baseMax * scaleFactor)
  // Высоту строки задаёт самый «высокий» из источников: 0.62 от ширины — ландшафтная
  // догадка, при которой портретной плитке доставалась та же низкая ячейка и видео
  // ужималось по высоте, оставляя пустоту по бокам. Потолок в 2.2 ширины держит
  // сцену осмысленной, если участник прислал совсем узкую дорожку.
  const narrowestAr = tiles.reduce((min, t) => Math.min(min, aspects[t.key] ?? 1.62), Infinity)
  const tileH = Math.round(tileMax / Math.max(0.45, Math.min(1.62, narrowestAr)))
  const tileAvatar = Math.round((cols <= 1 ? 116 : cols === 2 ? 100 : cols === 3 ? 76 : 58) * (chatOpen ? 0.72 : 1) * (isMobile ? 0.8 : 1) * (landscapeCallViewport && n > 4 ? 0.75 : 1))
  const tileMinHeight = Math.max(50, tileAvatar + 20)

  // Фокус: раскрытая на весь экран плитка (клик по участнику). Если её участник вышел —
  // focusedTile станет null и покажется сетка.
  const focusedTile = focusKey ? tiles.find((t) => t.key === focusKey) ?? null : null

  // На телефоне сцена по умолчанию показывает ОДНОГО участника во всю область, а
  // остальных — маленькой плашкой поверх (как в звонках FaceTime и WhatsApp). Сетка
  // равных плиток на узком экране оставляла большую часть площади пустой: видео жалось
  // в полоску наверху, а под ним был пустой фон до самых кнопок.
  // Крупной становится ТОЛЬКО плитка с видео: у участника с выключенной камерой
  // разворачивать нечего, кроме аватара во весь экран. Проверяем тем же videoForUser,
  // которым плитка рисуется, — иначе выбор главного и то, что реально видно, могут
  // разойтись, и крупным встанет как раз тот, у кого видео нет.
  // Приоритет: чужая демонстрация экрана → любая демонстрация → чужая камера → своя.
  const videoTiles = tiles.filter((t) => !!videoForUser(t.username))
  const autoMainTile =
    videoTiles.find((t) => !t.isLocal && videoForUser(t.username)?.source === 'screen') ??
    videoTiles.find((t) => videoForUser(t.username)?.source === 'screen') ??
    videoTiles.find((t) => !t.isLocal) ??
    videoTiles[0] ??
    null
  // Тап по маленькой плашке делает её главной, тап по главной — возвращает выбор по умолчанию.
  // Демонстрация экрана разворачивается крупно и на ДЕСКТОПЕ: в сетке равных ячеек она
  // получала ту же клетку, что и аватары, и портретный экран телефона (9:19.5) сжимался
  // в узкую полоску — самое важное на экране оказывалось самым мелким.
  const sharedScreenTile = videoTiles.find((t) => videoForUser(t.username)?.source === 'screen') ?? null

  // Пока камеры у всех выключены (videoTiles пуст), раскладка остаётся сеткой равных
  // плиток — переключение происходит в тот момент, когда в звонке появляется первое видео.
  // Выбор тапом уважаем всегда, в том числе для участника без камеры: он уезжает в центр
  // карточкой (см. .cs-tile.focus.novideo), а тот, у кого видео, встаёт на его место в
  // плашке. САМ по себе, без тапа, участник без видео крупным никогда не становится —
  // это решает autoMainTile.
  const mainTile = isMobile
    ? videoTiles.length > 0
      ? (focusedTile ?? autoMainTile)
      : null
    : focusKey === GRID_FOCUS
      ? null
      : (focusedTile ?? sharedScreenTile)
  // Демонстрация в главной плитке — особый случай (см. .cs-focus.sharing).
  const mainIsScreen = !!mainTile && videoForUser(mainTile.username)?.source === 'screen'
  // Поверх трансляции висит ОДНА плашка — с тем, кто сейчас говорит: лента из всех
  // участников закрыла бы существенную часть показываемого экрана. Пока молчат все,
  // держим последнего говорившего, иначе плашка прыгала бы между людьми на каждой паузе.
  const strippedTiles = mainTile ? tiles.filter((t) => t.key !== mainTile.key) : []
  // Себя в этой плашке не показываем: смотреть на собственное превью, пока идёт чужая
  // трансляция, незачем — место занимает собеседник. Своя плитка остаётся последним
  // запасным вариантом, когда в звонке больше никого.
  const speakerCandidates = strippedTiles.filter((t) => !t.isLocal)
  const speakerTile =
    speakerCandidates.find((t) => t.username && live.speaking.has(t.username)) ??
    speakerCandidates.find((t) => t.key === lastSpeakerKey) ??
    speakerCandidates[0] ??
    strippedTiles[0] ??
    null
  const speakerOverlay = mainIsScreen && isMobile && !landscapeCallViewport
  const previewTiles = mainIsScreen && isMobile ? (speakerTile ? [speakerTile] : []) : strippedTiles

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

  // Клик по плитке: отмечаем участника выбранным, повторный клик снимает отметку.
  // Развернётся ли он крупно — решает mainTile: у участника без видео разворачивать нечего,
  // но сам клик обязан оставаться живым и заметным.
  //
  // Клик по РАЗВЁРНУТОЙ плитке на десктопе возвращает сетку. Просто обнулить выбор мало:
  // демонстрация развернулась бы обратно сама на следующем же рендере. Поэтому «человек
  // попросил сетку» — это отдельное состояние, а не отсутствие выбора.
  const toggleFocus = (key: string, isBig: boolean) =>
    setFocusKey((prev) => {
      if (isBig) return !isMobile && sharedScreenTile ? GRID_FOCUS : null
      return prev === key ? null : key
    })

  // Плитка участника: видео (камера/экран) или аватар, имя + индикатор мьюта.
  // Клик — выбрать участника (и развернуть, если у него есть видео) либо снять выбор.
  const renderTile = (t: CallTile, variant: 'grid' | 'strip' | 'focus' | 'speaker', overlay?: ReactNode) => {
    const vid = videoForUser(t.username)
    const big = variant === 'focus'
    const ar = aspects[t.key]
    // В раскрытой плитке аватар не должен заполнять всю карточку: особенно при
    // открытом чате доступная высота меньше, и большой круг визуально обрезается.
    const av = big
      ? isMobile
        ? 80
        : compactCallViewport
          ? chatOpen ? 64 : 80
          : chatOpen ? 96 : 132
      : variant === 'speaker' ? 50 : variant === 'strip' ? 34 : tileAvatar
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
          // «speaker» — та же плашка, что в ленте, только компактнее и с крупным аватаром.
          (variant === 'strip' || variant === 'speaker') && 'strip',
          variant === 'speaker' && 'speaker',
          t.isLocal && 'self',
          vid ? 'hasvideo' : 'novideo',
          // Тап отмечает участника выбранным всегда — даже когда разворачивать нечего
          // (камера выключена). Иначе нажатие выглядит сломанным: ничего не происходит.
          focusKey === t.key && 'selected',
          t.username && live.speaking.has(t.username) && 'speaking'
        )}
        onClick={() => toggleFocus(t.key, big)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            toggleFocus(t.key, big)
          }
        }}
        onContextMenu={(e) => openAudioMenu(e, t.username, t.name, t.isLocal)}
        title={big ? 'Свернуть' : 'Развернуть на весь экран'}
        style={ar && variant !== 'grid' ? ({ '--tile-ar': ar } as CSSProperties) : undefined}
      >
        {vid ? (
          <VideoTile
            video={vid}
            mirror={t.isLocal && vid.source === 'camera'}
            fullscreen={vid.source === 'screen'}
            onFullscreenFallback={() => setFocusKey(t.key)}
            onAspect={(value) => setAspects((prev) => (prev[t.key] === value ? prev : { ...prev, [t.key]: value }))}
          >
            {bar}
            {overlay}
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
    <div className={cx('cs-stage', chatOpen && 'chat-open')}>
      <div className="cs-status-row">
        <span className={cx('cs-pill', q.cls === 'bad' && 'warn', q.cls === 'ok' && 'pending')}>
          <span className="cs-dot" /> {goodLink}
        </span>
        <span className={cx('cs-pill ghost', !active && 'pending')}>
          <Icon name="eq" size={16} className="cs-eq" /> {callStatusLabel}
        </span>
      </div>

      {mainTile ? (
        <div className={cx('cs-focus', mainIsScreen && 'sharing')}>
          {renderTile(
            mainTile,
            'focus',
            speakerOverlay && speakerTile ? (
              // Клик по плашке не должен заодно срабатывать как клик по самой трансляции.
              <div className="cs-strip cs-strip-inframe" onClick={(event) => event.stopPropagation()}>
                {renderTile(speakerTile, 'speaker')}
              </div>
            ) : undefined
          )}
          {!speakerOverlay && previewTiles.length > 0 && (
            <div className="cs-strip">
              {previewTiles.map((t) => renderTile(t, 'strip'))}
            </div>
          )}
        </div>
      ) : (
        <div
          className="cs-gallery"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, ${tileMax}px))`,
            gridTemplateRows: `repeat(${rows}, minmax(${tileMinHeight}px, 1fr))`,
            // 100% — доступная высота сцены: строка под портрет просит больше, чем есть
            // на невысоком окне, и без этого ограничителя сетка вылезала бы за экран.
            maxHeight: `min(100%, ${rows * tileH + 46}px)`,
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
      <button className={cx('cs-ctl', v.muted && 'off')} onClick={v.toggleMute} disabled={v.micError} aria-label={v.muted ? 'Включить микрофон' : 'Выключить микрофон'} aria-pressed={!v.muted}>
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
      <button className={cx('cs-ctl', v.cameraOn && 'accent')} onClick={v.toggleCamera} aria-label={v.cameraOn ? 'Выключить камеру' : 'Включить камеру'} aria-pressed={v.cameraOn}>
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
      <button className={cx('cs-ctl', v.screenOn && 'accent')} onClick={v.toggleScreen} aria-label={v.screenOn ? 'Остановить демонстрацию экрана' : 'Начать демонстрацию экрана'} aria-pressed={v.screenOn}>
        <Icon name="screen" size={22} />
      </button>
      <span className="cs-ctl-label">Демонстрация</span>
    </div>
  )
  const ctlHangup = (
    <div className="cs-ctl-wrap">
      <button className="cs-ctl danger" onClick={v.hangUp} aria-label="Завершить звонок">
        <Icon name="phone" size={22} />
      </button>
      <span className="cs-ctl-label">Завершить</span>
    </div>
  )
  const ctlSettings = (
    <div className="cs-ctl-wrap">
      <button
        className={cx('cs-ctl', sheetOpen && 'accent')}
        onClick={() => setSheetOpen(true)}
        aria-label="Открыть настройки звонка"
        aria-expanded={sheetOpen}
      >
        <Icon name="gear" size={22} />
      </button>
      <span className="cs-ctl-label">Настройки</span>
    </div>
  )

  const ap = v.audioProcessing
  const tuning = v.voiceTuning
  // Набор настроек, подписи и правила видимости — из lib/audio/micControls, общего с
  // настройками профиля. Раньше звонок вёл свой список и знал только про шумодав, эхо и
  // автоусиление: подавления щелчков, дальних голосов, режима микрофона, порога и
  // громкости здесь не было вовсе — а ищут их как раз посреди разговора.
  //
  // Описания режимов убраны (и здесь, и в настройках): кнопки называют себя сами.
  // Остаётся только состояние, которого не видно больше нигде, — не поднявшаяся
  // нейросеть. В звонке замер живой, поэтому статус берём прямо из него.
  const noiseHint = noiseSuppressionHint(ap.noiseSuppression, v.noiseSuppressor, androidAudioPath)
  const toggles = micToggles(ap, {
    androidAudioPath,
    clickStatus: v.clickSuppressor,
    denoiserStatus: v.noiseSuppressor,
  })

  const callSettingsPanel = sheetOpen && (
    <div className="cs-sheet-overlay" onClick={closeCallSettings}>
      <div
        className="cs-sheet cs-call-settings"
        role="dialog"
        aria-modal="true"
        aria-label="Настройки звонка"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cs-sheet-grab" />
        <div className="cs-sheet-head">
          <div>
            <div className="cs-sheet-title">Настройки звонка</div>
            <div className="cs-sheet-subtitle">Устройства и обработка микрофона</div>
          </div>
          <button className="cs-sheet-close" onClick={closeCallSettings} aria-label="Закрыть настройки звонка">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="cs-sheet-body">
          <section className="cs-settings-section" aria-labelledby="call-devices-title">
            <div className="cs-settings-section-title" id="call-devices-title">Устройства</div>
            <DeviceSelect label="Микрофон" icon="mic" devs={devices.mics} value={v.micId} onChange={v.setMicId} />
            <DeviceSelect label="Динамик" icon="speaker" devs={devices.spks} value={v.spkId} onChange={v.setSpkId} />
            <DeviceSelect label="Камера" icon="video" devs={devices.cams} value={v.camId} onChange={v.setCamId} />
          </section>

          <section className="cs-settings-section" aria-labelledby="call-filters-title">
            <div className="cs-settings-section-title" id="call-filters-title">Фильтры микрофона</div>
            <div className="cs-filter-label">Шумоподавление</div>
            <div className="cs-filter-modes">
              {androidAudioPath ? (
                <button type="button" className="cs-filter-mode active" disabled>Системное</button>
              ) : (
                NOISE_MODES.map((mode) => (
                  <button
                    type="button"
                    key={mode.value}
                    className={cx('cs-filter-mode', ap.noiseSuppression === mode.value && 'active')}
                    onClick={() => v.setAudioProcessing({ ...ap, noiseSuppression: mode.value })}
                  >
                    {mode.label}
                  </button>
                ))
              )}
            </div>
            {noiseHint && <div className="cs-filter-hint">{noiseHint}</div>}

            {toggles.map((toggle) => (
              <button
                key={toggle.key}
                type="button"
                className="cs-filter-toggle"
                aria-pressed={toggle.checked}
                disabled={toggle.disabled}
                onClick={() => v.setAudioProcessing({ ...ap, [toggle.key]: !ap[toggle.key] })}
              >
                <span>
                  <strong>{toggle.title}</strong>
                  <small>{toggle.sub}</small>
                </span>
                <span className={cx('cs-filter-switch', toggle.checked && 'on')} aria-hidden><i /></span>
              </button>
            ))}

            {toggles.length > 0 && (
              <div className="cs-filter-hint">
                {androidAudioPath
                  ? 'Системная обработка применяется во всех звонках и голосовых комнатах.'
                  : 'Изменения сохраняются сразу; микрофон может кратко перезапуститься.'}
              </div>
            )}
          </section>

          {/* Ровно то же, что на вкладке «Голос и звук» в настройках: посреди разговора
              за этим идут чаще всего («меня не слышно», «шумно жму на кнопки»), а
              настройки приходилось искать в профиле, вылезая из звонка. */}
          <section className="cs-settings-section" aria-labelledby="call-input-title">
            <div className="cs-settings-section-title" id="call-input-title">Микрофон</div>
            <div className="cs-filter-label">Режим микрофона</div>
            <div className="cs-filter-modes">
              {micModeOptions(androidAudioPath).map((mode) => (
                <button
                  type="button"
                  key={mode.value}
                  className={cx('cs-filter-mode', tuning.inputMode === mode.value && 'active')}
                  onClick={() => v.setVoiceTuning({ ...tuning, inputMode: mode.value })}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            {!androidAudioPath && tuning.inputMode === 'ptt' ? (
              <>
                <div className="cs-filter-label">Клавиша</div>
                <button
                  type="button"
                  className={cx('cs-filter-key', capturingPtt && 'active')}
                  onClick={() => setCapturingPtt(true)}
                >
                  {capturingPtt ? 'Нажмите клавишу…' : formatKeyLabel(tuning.pttKey)}
                </button>
                <div className="cs-filter-hint">Пока клавиша зажата — вас слышно.</div>
              </>
            ) : (
              !androidAudioPath && (
                <>
                  <div className="cs-filter-label">
                    Порог активации: {tuning.vadThreshold === 0 ? 'выкл (передавать всегда)' : `${tuning.vadThreshold}%`}
                  </div>
                  <input
                    type="range"
                    className="cs-filter-range"
                    min={0}
                    max={100}
                    step={1}
                    value={tuning.vadThreshold}
                    aria-label="Порог активации"
                    onChange={(e) => v.setVoiceTuning({ ...tuning, vadThreshold: Number(e.target.value) })}
                  />
                  <div className="cs-filter-hint">
                    Микрофон открывается, когда громкость выше порога. 0 — передавать всегда.
                  </div>
                </>
              )
            )}

            {!androidAudioPath && (
              <>
                <div className="cs-filter-label">Громкость микрофона: {tuning.micGain}%</div>
                <input
                  type="range"
                  className="cs-filter-range"
                  min={0}
                  max={200}
                  step={5}
                  value={tuning.micGain}
                  aria-label="Громкость микрофона"
                  onChange={(e) => v.setVoiceTuning({ ...tuning, micGain: Number(e.target.value) })}
                />
              </>
            )}

            {androidAudioPath && (
              <div className="cs-filter-hint">
                На телефоне используется прямой микрофон с системным эхоподавлением: передача по кнопке,
                порог и программное усиление здесь отключены, чтобы не потерять звук в звонке.
              </div>
            )}
          </section>
        </div>
      </div>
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
            <Avatar name={headName} url={headAvatar} size={36} online={!callGroup} />
            <div className="cs-mhead-meta">
              <div className="cs-chead-top">
                <span className="cs-chead-name">{headName}</span>
                <span className="cs-badge">{callLabel}</span>
              </div>
              <span className="cs-mhead-time">
                {callStatusLabel} {active ? `• ${formatDuration(callSeconds)}` : ''}
              </span>
            </div>
          </div>
          <div className="cs-mhead-actions">
            <button className="cs-iconbtn" onClick={() => setAddOpen(true)} title="Добавить в звонок">
              <Icon name="user-plus" size={18} />
            </button>
          </div>
        </header>

        {stage}

        <div className="cs-mctls">
          {ctlMic}
          {ctlCam}
          {ctlScreen}
          {/* Чат звонка пишет в личку собеседника. В групповом звонке такой лички нет —
              кнопку убираем; переписка группы остаётся доступной, если свернуть звонок. */}
          {!callGroup && (
          <div className="cs-ctl-wrap">
            <button
              className={cx('cs-ctl cs-chat-trigger', chatOpen && 'accent active')}
              onClick={() => setChatOpen(!chatOpen)}
              aria-label={chatAriaLabel}
              aria-expanded={chatOpen}
            >
              <Icon name="chat" size={22} />
              {chatBadge}
            </button>
            <span className="cs-ctl-label">Чат</span>
          </div>
          )}
          {ctlSettings}
          {ctlHangup}
        </div>

        {!callGroup && <CallChatPanel peer={peer} open={chatOpen} />}

        {callSettingsPanel}

        {addOpen && <AddToCall addable={addable} nameOf={nameOf} onPick={(f) => { v.inviteToCall(f); setAddOpen(false) }} onClose={() => setAddOpen(false)} />}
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
                      max={volumeCeiling}
                      step={5}
                      value={Math.min(vol, volumeCeiling)}
                      onChange={(e) => v.setUserVolume(p.username, Number(e.target.value) / 100)}
                    />
                    <b className={cx(vol > 100 && 'cs-rrow-boost')}>{vol}%</b>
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

      <div className="cs-sec-h">Качество связи</div>
      <div className="cs-quality">
        <Icon name="signal" size={22} className={cx('cs-q-ic', q.cls)} />
        <div className="cs-q-info">
          <div className={cx('cs-q-label', q.cls)}>{active ? q.label : '—'}</div>
          <div className="cs-q-sub">{live.ping != null ? `Пинг: ${live.ping} мс` : 'Измеряем…'}</div>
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
        <button className="cs-side-back" onClick={() => minimizeTo(backPath)}>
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
                  {c.user.id === peer.id ? 'Личный звонок' : <ConversationPreview convo={c} />}
                </span>
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* центр — сцена */}
      <main className="cs-center">
        <header className="cs-chead">
          <Avatar name={headName} url={headAvatar} size={44} online={!callGroup} />
          <div className="cs-chead-meta">
            <div className="cs-chead-top">
              <span className="cs-chead-name">{headName}</span>
              <span className="cs-badge">{callLabel}</span>
            </div>
            <div className="cs-chead-sub">
              {callStatusLabel} <span className="cs-dotsep">•</span> {active ? formatDuration(callSeconds) : ''}
              <Icon name="signal" size={15} className={cx('cs-chead-signal', q.cls)} />
            </div>
          </div>
          <div className="cs-chead-actions">
            <button className="cs-iconbtn" onClick={() => setAddOpen(true)} title="Добавить в звонок">
              <Icon name="user-plus" size={18} />
            </button>
            <button
              className={cx('cs-iconbtn cs-params-toggle', paramsOpen && 'active')}
              onClick={() => setParamsOpen((current) => !current)}
              aria-label={paramsOpen ? 'Закрыть параметры звонка' : 'Открыть параметры звонка'}
              aria-controls="call-params-panel"
              aria-expanded={paramsOpen}
            >
              <Icon name="menu" size={20} />
            </button>
          </div>
        </header>

        {stage}

        <div className="cs-dctls">
          {ctlMic}
          {ctlCam}
          {ctlScreen}
          {/* Чат звонка пишет в личку собеседника. В групповом звонке такой лички нет —
              кнопку убираем; переписка группы остаётся доступной, если свернуть звонок. */}
          {!callGroup && (
          <div className="cs-ctl-wrap">
            <button
              className={cx('cs-ctl cs-chat-trigger', chatOpen && 'accent active')}
              onClick={() => setChatOpen(!chatOpen)}
              aria-label={chatAriaLabel}
              aria-expanded={chatOpen}
            >
              <Icon name="chat" size={22} />
              {chatBadge}
            </button>
            <span className="cs-ctl-label">Чат</span>
          </div>
          )}
          {ctlSettings}
          {ctlHangup}
        </div>

        {!callGroup && <CallChatPanel peer={peer} open={chatOpen} />}
        {callSettingsPanel}
      </main>

      {paramsOpen && <button className="cs-params-backdrop" onClick={() => setParamsOpen(false)} aria-label="Закрыть параметры звонка" />}

      {/* На всех десктопных и планшетных ширинах параметры открываются выезжающим drawer. */}
      <aside id="call-params-panel" className={cx('cs-params', paramsOpen && 'open')}>
        <div className="cs-params-head">
          <div className="cs-params-title">Параметры звонка</div>
          <button className="cs-params-close" onClick={() => setParamsOpen(false)} aria-label="Закрыть параметры звонка">
            <Icon name="close" size={18} />
          </button>
        </div>
        {paramsContent}
      </aside>

      {addOpen && <AddToCall addable={addable} nameOf={nameOf} onPick={(f) => { v.inviteToCall(f); setAddOpen(false) }} onClose={() => setAddOpen(false)} />}
    </div>
  )
}

// Выпадающий выбор устройства в панели настроек звонка — кастомный дропдаун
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
