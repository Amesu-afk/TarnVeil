import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import AvatarCropModal from '../components/AvatarCropModal'
import { Icon } from '../components/ui/Icon'
import { api, appOrigin, setMediaToken, IS_DESKTOP, IS_ELECTRON, IS_TAURI } from '../lib/net/api'
import { formatAgo } from '../lib/format'
import {
  countRetiredOnServer,
  createRecoveryCode,
  inspectRewrapOutlook,
  prepareRewrapForNewPassword,
  recoverWithCode,
  recoveryCodeFileContents,
  retiredKeyCount,
  unlockRetiredKeys,
  type RewrapOutlook
} from '../lib/crypto/e2ee'
import type { Release } from '../data/changelog'
import GuestLogoutConfirm from '../components/GuestLogoutConfirm'
import { useDesktopUpdate } from '../components/DesktopUpdatePrompt'
import { copyText, cx } from '../lib/ui'
import { markRecoveryCodeSaved, markRecoveryCodeShown } from '../lib/crypto/recoveryCodeSaved'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import LanguageSwitcher from '../i18n/LanguageSwitcher'
import { privacyPolicyPath, useLanguage } from '../i18n/LanguageProvider'
import { useTranslationSettings } from '../i18n/translation'
import { TRANSLATION_LANGUAGES, languageName } from '../lib/translate/languages'
import { useVoiceCtx } from '../app/VoiceProvider'
import { isMobileAudioPath } from '../lib/platform/mobileAudio'
import {
  browserNoiseSuppression,
  clickSuppressionProfile,
  clickSuppressorRunsBeforeDenoiser,
  configureVoiceLimiter,
  effectiveClickSuppression,
  effectiveOwnVoiceGate,
  hasIntegratedNoiseFeatures,
  isNeuralMode,
  voiceLimiterNeeded,
  type NoiseSuppressionMode,
} from '../lib/audio/audioTuning'
import { createDeepFilterNode } from '../lib/audio/deepFilterNet'
import { createOwnVoiceGate, spectralBrightness, type OwnVoiceGate } from '../lib/audio/ownVoiceGate'
import {
  createClickSuppressorNode,
  installInputNoiseHints,
  observeClickSuppressor,
  type ClickSuppressorReport,
} from '../lib/audio/clickSuppressor'
import { ToneTracker, type ToneReading } from '../lib/audio/pitchDetector'
import {
  createSmartNetNode,
  type SmartNetNode,
} from '../lib/audio/smartnet'
import { createVoiceLeveler, type VoiceLeveler } from '../lib/audio/voiceLeveler'
import { createComfortNoise, type ComfortNoise } from '../lib/audio/comfortNoise'
import { useAndroidUpdate } from '../components/AndroidUpdatePrompt'
import { useMediaQuery } from '../hooks/useIsMobile'

// Лестница по силе: чем правее, тем чище звук и тем дороже он обходится.
const NOISE_MODES: { value: NoiseSuppressionMode; label: string }[] = [
  { value: 'off', label: 'Выкл' },
  { value: 'browser', label: 'Обычное' },
  { value: 'smartnet', label: 'Умное' },
  { value: 'deep', label: 'Сильное' },
]

interface AdminUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  serverCount?: number
  messageCount?: number
}

// Активный вход с одного устройства (GET /auth/sessions)
interface DeviceSession {
  id: string
  device: string
  ip: string | null
  createdAt: string
  lastSeenAt: string
  current: boolean
}

// Сборка, отвечающая на запросы (GET /version)
interface ServerBuild {
  version: string
  commit: string | null
  startedAt: string
}

// Порог мобильной раскладки настроек. ОБЯЗАН совпадать с @media в shell.css:
// там настройки превращаются в полноэкранный лист, а здесь по нему выбирается
// размер аватара (он задаётся инлайновым стилем, и CSS-правило его не перебьёт).
const SETTINGS_NARROW_QUERY = '(max-width: 640px)'

// Готовые статусы. Значение — то, что увидят другие (с эмодзи, как было), подпись —
// короткая, под плитку на телефоне; на десктопе плиток нет и показывается значение.
const STATUS_PRESETS = [
  { value: '🎮 Играю', label: 'Играю', icon: 'play' },
  { value: '🎧 Слушаю музыку', label: 'Музыка', icon: 'headphones' },
  { value: '💻 Работаю', label: 'Работаю', icon: 'monitor' },
  { value: '😴 Отдыхаю', label: 'Отдыхаю', icon: 'sun' },
]

type SettingsTab = 'profile' | 'voice' | 'notifications' | 'language' | 'privacy' | 'updates' | 'about' | 'account'

// Навигация — только текст (без иконок): у активного пункта акцентная полоса слева.
// sub — подзаголовок в шапке активного раздела.
const TABS: { id: SettingsTab; label: string; sub: string }[] = [
  { id: 'profile', label: 'Профиль', sub: 'Как вас видят другие' },
  { id: 'voice', label: 'Голос и звук', sub: 'Устройства и обработка микрофона' },
  { id: 'notifications', label: 'Уведомления', sub: 'Что присылать в push' },
  { id: 'language', label: 'Язык и перевод', sub: 'Язык интерфейса и перевод сообщений' },
  { id: 'privacy', label: 'Приватность', sub: 'Блокировки и данные' },
  { id: 'updates', label: 'Обновление', sub: 'Проверка версии и установка новых сборок' },
  { id: 'about', label: 'Что нового', sub: 'Версия сборки и история изменений' },
  { id: 'account', label: 'Аккаунт', sub: 'Пароль, сессия и удаление' },
]

// Где именно запущено приложение — веб, APK или десктопная оболочка. Считается один раз:
// оболочка за время сессии не меняется.
const PLATFORM_LABEL =
  Capacitor.getPlatform() === 'android' ? 'Android' : IS_TAURI ? 'Windows (Tauri)' : IS_ELECTRON ? 'Windows' : 'Веб'

// Дата релиза «ГГГГ-ММ-ДД» → «31 июля 2026». Собираем локальным конструктором:
// new Date('2026-07-31') читается как UTC и в западных поясах уезжает на день назад.
function formatReleaseDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return new Date(y, m - 1, d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

// Человеко-понятная подпись клавиши по KeyboardEvent.code для кнопки рации.
function formatKeyLabel(code: string): string {
  if (!code) return '—'
  if (code === 'Space') return 'Пробел'
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Arrow')) return { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }[code] ?? code
  const named: Record<string, string> = {
    ControlLeft: 'Ctrl', ControlRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift',
    AltLeft: 'Alt', AltRight: 'Alt', Backquote: '`', Enter: 'Enter', Tab: 'Tab',
  }
  return named[code] ?? code
}

// Настройки аккаунта, разбитые на вкладки (навигация слева, как в Discord):
// профиль, голос и звук, уведомления, приватность, аккаунт.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»);
// initialTab — чтобы гостевой баннер открывал сразу вкладку «Аккаунт».
// Тон — точным числом, шум — округлённо и с «≈»: у щелчка нет частоты, у него
// есть центр энергии, и точность до герца тут была бы враньём.
function formatTone(reading: ToneReading): string {
  if (reading.pitched) return `${Math.round(reading.hz)} Гц`
  return reading.hz >= 1000
    ? `≈ ${(reading.hz / 1000).toFixed(1)} кГц`
    : `≈ ${Math.round(reading.hz / 10) * 10} Гц`
}

export default function SettingsModal({ onClose, initialTab }: { onClose: () => void; initialTab?: SettingsTab }) {
  const { user, token, onUserUpdate, onLogout, onTokenUpdate } = useAppCtx()
  const { statusOf, setStatus } = useAppData()
  const voice = useVoiceCtx()
  const androidUpdate = useAndroidUpdate()
  const desktopUpdate = useDesktopUpdate()
  const narrow = useMediaQuery(SETTINGS_NARROW_QUERY)
  const nav = useNavigate()
  // Должно совпадать с TarnMedia: браузеры на телефонах и планшетах используют
  // прямую дорожку микрофона, хотя Capacitor там сообщает platform = web.
  const androidAudioPath = isMobileAudioPath()
  const voiceCallActive = !!voice.voiceChannelId || voice.callStatus !== null

  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'profile')
  const { language } = useLanguage()
  const translation = useTranslationSettings()

  const [nick, setNick] = useState(user.displayName || '')
  const [profileBusy, setProfileBusy] = useState(false)
  const [statusDraft, setStatusDraft] = useState(() => statusOf(user.id) || '')
  const [msg, setMsg] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null)
  const avatarInput = useRef<HTMLInputElement>(null)

  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [spks, setSpks] = useState<MediaDeviceInfo[]>([])

  // Тонкая настройка микрофона + живой тест уровня
  const [micTestOn, setMicTestOn] = useState(false)
  // Оба состояния питают ТЕКСТ под режимом («работает» / «не удалось включить»),
  // а не отладочную панель: та вместе с A/B «сырой ↔ обработанный» была оснасткой
  // для сравнения нашей модели с прежним «Умным» и убрана вместе с ним.
  const [micTestPitch, setMicTestPitch] = useState<ToneReading | null>(null)
  const [micTestNoiseSuppressor, setMicTestNoiseSuppressor] = useState<boolean | null>(null)
  const [micTestClickSuppressor, setMicTestClickSuppressor] = useState<boolean | null>(null)
  // Что подавитель щелчков сделал за эту проверку. Отдельно от флага выше: тот
  // говорит «фильтр включился», а это — «фильтр сработал», и второе владельцу
  // микрофона видно только здесь.
  const [micTestClicks, setMicTestClicks] = useState<ClickSuppressorReport | null>(null)
  const [loginRevealed, setLoginRevealed] = useState(false)
  const [loginCopied, setLoginCopied] = useState(false)
  const [capturingPtt, setCapturingPtt] = useState(false)
  const meterRef = useRef<HTMLDivElement>(null)
  const gainNodeRef = useRef<GainNode | null>(null)
  const sinkNodeRef = useRef<GainNode | null>(null)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const tuning = voice.voiceTuning

  const [pwCur, setPwCur] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwMsg, setPwMsg] = useState('')

  // Код восстановления: заведён ли (null — ещё не спрашивали) и свежесозданный код,
  // который показываем ровно один раз — на сервере лежит только обёртка, повторно
  // показать его неоткуда.
  const [hasRecoveryCode, setHasRecoveryCode] = useState<boolean | null>(null)
  const [freshRecoveryCode, setFreshRecoveryCode] = useState('')
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryMsg, setRecoveryMsg] = useState('')
  const [recoveryCopied, setRecoveryCopied] = useState(false)

  // Отставные пары: сколько лежит на сервере и сколько удалось поднять в этой вкладке.
  // Поднятые ключи живут только в памяти — на диск их не кладём, это ключи от переписки,
  // к которой человек уже потерял обычный доступ.
  const [retiredCount, setRetiredCount] = useState(0)
  const [retiredOpened, setRetiredOpened] = useState(() => retiredKeyCount())
  const [retiredSecret, setRetiredSecret] = useState('')
  const [retiredBusy, setRetiredBusy] = useState(false)
  const [retiredMsg, setRetiredMsg] = useState('')

  // Состояние ключа ТЕКУЩЕЙ пары: подходит ли тот, что лежит на этом устройстве.
  // Нужно, чтобы предложить ввод кода ровно тем, у кого переписка не открывается.
  const [keyOutlook, setKeyOutlook] = useState<RewrapOutlook | null>(null)
  const [currentSecret, setCurrentSecret] = useState('')
  const [currentBusy, setCurrentBusy] = useState(false)
  const [currentMsg, setCurrentMsg] = useState('')

  // «Закрепить аккаунт» (только для гостя): свои логин + пароль вместо сгенерированных
  const [claimU, setClaimU] = useState('')
  const [claimPw, setClaimPw] = useState('')
  const [claimMsg, setClaimMsg] = useState('')
  const [claimBusy, setClaimBusy] = useState(false)
  const [guestLogoutOpen, setGuestLogoutOpen] = useState(false)

  const [blocked, setBlocked] = useState<AdminUser[] | null>(null)

  // Активные входы (устройства). null — ещё не загружали.
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null)
  const [sessionsMsg, setSessionsMsg] = useState('')

  // Сборка сервера (GET /version). null — ещё не спрашивали.
  const [serverBuild, setServerBuild] = useState<ServerBuild | null>(null)
  const [aboutCopied, setAboutCopied] = useState(false)

  // История версий: подгружается отдельным чанком при заходе на вкладку «Что нового».
  const [changelog, setChangelog] = useState<Release[] | null>(null)
  // Какие релизы раскрыты. Свежий раскрываем сами — обычно смотрят именно его.
  const [openReleases, setOpenReleases] = useState<Set<string>>(() => new Set())

  const [delOpen, setDelOpen] = useState(false)
  const [delPw, setDelPw] = useState('')
  const [delMsg, setDelMsg] = useState('')
  const [delBusy, setDelBusy] = useState(false)
  const [updateMessage, setUpdateMessage] = useState('')

  // Сообщение-результат относится к конкретному действию — при смене вкладки убираем
  function switchTab(next: SettingsTab) {
    setTab(next)
    setMsg('')
    // Логин прячем обратно: он раскрывается только по явному нажатию, и уход на
    // другую вкладку — конец этого «сеанса показа». Иначе раскрытым он оставался
    // до самого закрытия настроек, хотя показать его просили один раз.
    setLoginRevealed(false)
    setLoginCopied(false)
  }

  // У APK и десктопной оболочки версия своя (её знает нативная часть), у веба — вшитая
  // в бандл на сборке. Нативную спрашивать не нужно: оба провайдера обновлений сами
  // узнают её при старте.
  const clientVersion = androidUpdate.installedVersion || desktopUpdate.installedVersion || __APP_VERSION__

  async function copyAbout() {
    const server = serverBuild?.version
      ? `${serverBuild.version}${serverBuild.commit ? ` · ${serverBuild.commit}` : ''}`
      : 'неизвестно'
    const ok = await copyText(
      [`TarnVeil ${clientVersion || '—'} · ${PLATFORM_LABEL}`, `Сервер: ${server}`, navigator.userAgent].join('\n')
    )
    if (ok) setAboutCopied(true)
  }

  // Списки устройств нужны только на вкладке звука: кратко берём микрофон, чтобы
  // получить названия (без доступа список пуст). Раньше это делалось при каждом
  // открытии настроек — теперь только когда реально смотришь настройки звука.
  useEffect(() => {
    if (tab !== 'voice') return
    // A second Android capture can compete with the active call's AudioRecord
    // and break routing/AEC. Keep the existing device list while in a call.
    if (androidAudioPath && voiceCallActive) return
    let alive = true
    ;(async () => {
      try {
        await navigator.mediaDevices
          ?.getUserMedia({ audio: true })
          .then((s) => s.getTracks().forEach((t) => t.stop()))
          .catch(() => {})
        const devs = await navigator.mediaDevices.enumerateDevices()
        if (!alive) return
        setMics(devs.filter((d) => d.kind === 'audioinput'))
        setSpks(devs.filter((d) => d.kind === 'audiooutput'))
      } catch {
        /* устройства недоступны — оставим пусто */
      }
    })()
    return () => {
      alive = false
    }
  }, [tab, androidAudioPath, voiceCallActive])

  // Заблокированные подгружаются сами при заходе на вкладку приватности
  useEffect(() => {
    if (tab !== 'privacy' || blocked !== null) return
    api
      .listBlocks(token)
      .then((r) => setBlocked(r.blocked))
      .catch(() => setBlocked([]))
  }, [tab, blocked, token])

  // Что за сборка на сервере — при заходе на вкладку «Что нового»
  useEffect(() => {
    if (tab !== 'about' || serverBuild !== null) return
    api
      .serverVersion(token)
      .then((r) => setServerBuild(r))
      .catch(() => setServerBuild({ version: '', commit: null, startedAt: '' }))
  }, [tab, serverBuild, token])

  // История версий — там же. Отдельный чанк: в основной бандл её тащить незачем.
  useEffect(() => {
    if (tab !== 'about' || changelog !== null) return
    let alive = true
    import('../data/changelog')
      .then((m) => {
        if (!alive) return
        setChangelog(m.CHANGELOG)
        // Раскрываем ту версию, что у пользователя установлена (а если её в истории
        // нет — самую свежую): именно её он и пришёл смотреть.
        const mine = m.CHANGELOG.find((r) => r.version === clientVersion)
        const first = mine ?? m.CHANGELOG[0]
        if (first) setOpenReleases(new Set([first.version]))
      })
      .catch(() => {
        if (alive) setChangelog([])
      })
    return () => {
      alive = false
    }
  }, [tab, changelog, clientVersion])

  // Список устройств — при заходе на вкладку аккаунта
  useEffect(() => {
    if (tab !== 'account' || sessions !== null) return
    api
      .getSessions(token)
      .then((r) => setSessions(r.sessions))
      .catch(() => setSessions([]))
  }, [tab, sessions, token])

  async function revokeSession(id: string) {
    setSessionsMsg('')
    try {
      await api.revokeSession(id, token)
      setSessions((prev) => (prev ? prev.filter((s) => s.id !== id) : prev))
      setSessionsMsg('Вход завершён ✓')
    } catch (e) {
      setSessionsMsg(e instanceof Error ? e.message : 'Не удалось завершить вход')
    }
  }

  async function revokeOtherSessions() {
    setSessionsMsg('')
    try {
      const r = await api.revokeOtherSessions(token)
      setSessions((prev) => (prev ? prev.filter((s) => s.current) : prev))
      setSessionsMsg(r.revoked > 0 ? `Завершено входов: ${r.revoked} ✓` : 'Других устройств не было')
    } catch (e) {
      setSessionsMsg(e instanceof Error ? e.message : 'Не удалось завершить другие входы')
    }
  }

  async function saveNick() {
    setMsg('')
    try {
      const d = await api.changeDisplayName(nick.trim(), token)
      onUserUpdate(d.user)
      setMsg('Имя сохранено ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить имя')
    }
  }

  // Телефонный «Профиль» сохраняется одной кнопкой внизу вместо кнопки у каждого
  // поля. Шлём только то, что реально изменилось: иначе одно нажатие всегда уходило
  // бы двумя запросами и перезаписывало статус, которого никто не трогал.
  const nickChanged = nick.trim() !== (user.displayName || '')
  const statusChanged = statusDraft.trim() !== (statusOf(user.id) || '')
  const profileDirty = nickChanged || statusChanged

  async function saveProfile() {
    if (!profileDirty || profileBusy) return
    setProfileBusy(true)
    setMsg('')
    try {
      if (nickChanged) {
        const d = await api.changeDisplayName(nick.trim(), token)
        onUserUpdate(d.user)
      }
      if (statusChanged) await setStatus(statusDraft.trim())
      setMsg('Изменения сохранены ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить изменения')
    } finally {
      setProfileBusy(false)
    }
  }

  async function saveStatus(value?: string) {
    const nextStatus = (value ?? statusDraft).trim()
    setMsg('')
    try {
      await setStatus(nextStatus)
      setMsg(nextStatus ? 'Статус обновлён ✓' : 'Статус очищен ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось обновить статус')
    }
  }

  function pickAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setAvatarCropFile(file)
  }
  async function uploadAvatar(file: File) {
    setAvatarCropFile(null)
    setAvatarBusy(true)
    setMsg('')
    try {
      const up = await api.uploadFile(file, token)
      const d = await api.setAvatar(up.url, token)
      onUserUpdate(d.user)
    } catch (e2) {
      setMsg(e2 instanceof Error ? e2.message : 'Не удалось загрузить аватар')
    } finally {
      setAvatarBusy(false)
    }
  }
  async function removeAvatar() {
    setAvatarBusy(true)
    setMsg('')
    try {
      const d = await api.setAvatar(null, token)
      onUserUpdate(d.user)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось убрать аватар')
    } finally {
      setAvatarBusy(false)
    }
  }

  const ap = voice.audioProcessing
  // Только тумблеры: шумоподавление — не флаг, а режим, у него свой селектор.
  function toggleProc(key: 'echoCancellation' | 'autoGainControl') {
    voice.setAudioProcessing({ ...ap, [key]: !ap[key] })
  }

  // Честно говорим, что вышло на самом деле: выбранный режим — ещё не значит, что
  // нейросеть поднялась именно на этом устройстве.
  const noiseHint = (() => {
    if (androidAudioPath) {
      return 'На мобильном устройстве шумодав, эходав и автоусиление управляются системой и всегда включены для защиты разговора от эха'
    }
    if (ap.noiseSuppression === 'off') return 'Собеседники услышат фоновый шум как есть'
    if (ap.noiseSuppression === 'browser') return 'Убирает ровный фоновый шум: вентилятор, гул, шипение'
    const activeSuppressor = voiceCallActive
      ? voice.noiseSuppressor
      : micTestOn
        ? micTestNoiseSuppressor
        : null
    if (activeSuppressor === false) {
      return 'Не удалось включить на этом устройстве — работает обычное шумоподавление'
    }
    if (ap.noiseSuppression === 'deep') {
      return activeSuppressor
        ? 'Работает: максимальное подавление фона и усиленный фильтр ударов; на тихих согласных тембр может слегка меняться'
        : 'Самое чистое: максимальное подавление фона и усиленный фильтр клавиатуры. Заметно грузит процессор, добавляет около 40 мс задержки и при первом включении качает ~24 МБ'
    }
    if (ap.noiseSuppression === 'smartnet') {
      return activeSuppressor
        ? 'Работает: постоянный шум, дальняя фоновая речь, клавиатура и мышь обрабатываются нашей моделью'
        : 'Наша модель на полном диапазоне 48 кГц: постоянный шум, дальняя фоновая речь, клавиатура и мышь'
    }
    return activeSuppressor
      ? 'Работает: нейросеть вычищает шум даже во время речи, включая стук и щелчки'
      : 'Нейросеть вычищает шум даже во время речи, включая стук клавиш и щелчки мыши. При первом включении качает около 3 МБ'
  })()

  const clickStatus = voiceCallActive
    ? voice.clickSuppressor
    : micTestOn
      ? micTestClickSuppressor
      : null
  const clickHint = (() => {
    const effect = ap.noiseSuppression === 'deep'
        ? 'В «Сильном» используется максимальный профиль перед нейросетью.'
        : 'Приглушает стук клавиш и клики мыши; без нейросети профиль бережнее относится к речи.'
    if (clickStatus === false) return `Не запустился на этом устройстве — сейчас щелчки не обрабатываются. ${effect}`
    if (clickStatus === true) return `Работает. ${effect}`
    return `${effect} Запустите проверку микрофона, чтобы увидеть фактическое состояние фильтра.`
  })()

  // Живой тест микрофона: свой поток + анализатор, отражает выбранное устройство,
  // обработку и усиление. Уровень пишем прямо в ширину полоски (без ре-рендеров).
  useEffect(() => {
    if (tab !== 'voice' || !micTestOn || (androidAudioPath && voiceCallActive)) {
      if (androidAudioPath && voiceCallActive) setMicTestOn(false)
      setMicTestNoiseSuppressor(null)
      setMicTestClickSuppressor(null)
      return
    }
    let alive = true
    let raf = 0
    let ctx: AudioContext | null = null
    let stream: MediaStream | null = null
    let denoiser: AudioWorkletNode | null = null
    let smartnet: SmartNetNode | null = null
    let clickSuppressor: AudioWorkletNode | null = null
    let ownVoiceGate: OwnVoiceGate | null = null
    let voiceLeveler: VoiceLeveler | null = null
    let comfortNoise: ComfortNoise | null = null
    let disposeInputNoiseHints: (() => void) | null = null
    let disposeClickReport: (() => void) | null = null
    setMicTestNoiseSuppressor(null)
    setMicTestClickSuppressor(null)
    setMicTestClicks(null)
    ;(async () => {
      try {
        ctx = new AudioContext({ sampleRate: 48000 })
        if (!androidAudioPath && isNeuralMode(ap.noiseSuppression)) {
          if (ap.noiseSuppression === 'deep') {
            denoiser = await createDeepFilterNode(ctx)
          } else {
            smartnet = await createSmartNetNode(ctx)
            denoiser = smartnet?.node ?? null
            // Причину сбоя больше не показываем отдельной строкой: текст под режимом
            // и так честно говорит «не удалось включить — работает обычное».
            smartnet?.onFailure(() => setMicTestNoiseSuppressor(false))
          }
          if (!alive) {
            denoiser?.disconnect()
            smartnet?.dispose()
            return
          }
          setMicTestNoiseSuppressor(!!denoiser)
        } else {
          setMicTestNoiseSuppressor(null)
        }
        if (!androidAudioPath && effectiveClickSuppression(
          ap.noiseSuppression,
          ap.clickSuppression,
        )) {
          clickSuppressor = await createClickSuppressorNode(
            ctx,
            clickSuppressionProfile(ap.noiseSuppression),
          )
          if (!alive) {
            denoiser?.disconnect()
            smartnet?.dispose()
            clickSuppressor?.disconnect()
            return
          }
          setMicTestClickSuppressor(!!clickSuppressor)
        } else {
          setMicTestClickSuppressor(null)
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            // Прослушивание себя и эходав несовместимы. Опорный сигнал эходава —
            // ВЫХОД звуковой карты, а в нём при прослушивании звучит твой же голос:
            // эходав считает его эхом и вычитает из микрофона рывками, отчего
            // собственный голос слышен обрывками. Наушники не помогают — эходав
            // смотрит на аудиопоток, а не на то, есть ли акустическая петля.
            // Поэтому на время прослушивания эходав снимаем; в звонке он работает
            // как настроен, там монитора нет и подменять эхо нечем.
            // Монитор в «Проверить» звучит всегда, поэтому эходав здесь выключен
            // всегда: иначе он принимает наш же монитор за эхо и режет голос
            // обрывками. В звонке он работает как настроено.
            echoCancellation: false,
            noiseSuppression: browserNoiseSuppression(ap.noiseSuppression, !!denoiser),
            // При нейросети браузерный AGC выключен: вместо подъёма сырого фона ниже
            // ставится такой же post-denoise leveler, как в реальном звонке.
            autoGainControl: ap.autoGainControl && !denoiser,
            ...(voice.micId ? { deviceId: { exact: voice.micId } } : {}),
          },
          video: false,
        })
        if (!alive) { stream.getTracks().forEach((t) => t.stop()); return }
        const src = ctx.createMediaStreamSource(stream)
        const gain = ctx.createGain()
        gain.gain.value = voiceRef.current.voiceTuning.micGain / 100
        gainNodeRef.current = gain
        voiceLeveler = denoiser && ap.autoGainControl
          ? createVoiceLeveler(ctx, ap.noiseSuppression === 'deep' ? 'strong' : 'balanced')
          : null
        // Лимитер — только при усилении выше 100%, как и в звонке: иначе он придавливает
        // голос на каждый щелчок клавиши (см. voiceLimiterNeeded).
        const limiter = voiceLimiterNeeded(voiceRef.current.voiceTuning.micGain)
          ? configureVoiceLimiter(ctx.createDynamicsCompressor())
          : null
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        // Отдельный анализатор для частоты, и стоит он на СЫРОМ микрофоне, до
        // фильтров. Причина: щелчок мыши приходит на −44 dBFS, а шумодав уводит
        // его до −78 — ниже собственного шума микрофона. После фильтров мерить
        // там нечего, и никакой порог этого не исправит: сигнала уже нет.
        // Полоска уровня по-прежнему показывает обработанный звук.
        //
        // Своё окно ему нужно ещё и потому, что 512 сэмплов первого анализатора —
        // это 10.7 мс, куда не помещается и двух периодов мужского голоса, а его
        // fftSize завязан на spectralBrightness для гейта своего голоса.
        const pitchAnalyser = ctx.createAnalyser()
        pitchAnalyser.fftSize = 4096
        pitchAnalyser.smoothingTimeConstant = 0
        // По умолчанию minDecibels = −100, и getFloatFrequencyData обрезает всё
        // ниже до ровно −100. Щелчок длиной 60 сэмплов размазывается по 2049
        // бинам, каждый уходит под эту границу, и спектр приходит плоской стеной.
        // Именно это, а не порог по уровню, скрывало тихие щелчки.
        pitchAnalyser.minDecibels = -150
        // Нейросеть сглаживает фронт клика, поэтому в «Умном» и «Сильном» transient-фильтр
        // стоит ДО модели. Браузерный и выключенный режимы держат прежний порядок — после.
        // Анализатор частоты — первым звеном, сквозным: узел, не ведущий к
        // destination, движок вправе не прокачивать, и буфер остался бы нулевым.
        src.connect(pitchAnalyser)
        let head: AudioNode = pitchAnalyser
        const clickBeforeDenoiser = clickSuppressorRunsBeforeDenoiser(
          ap.noiseSuppression,
          !!denoiser,
          !!clickSuppressor,
        )
        if (clickBeforeDenoiser && clickSuppressor) {
          clickSuppressor.port.postMessage({ type: 'RESET' })
          head.connect(clickSuppressor)
          head = clickSuppressor
        }
        if (denoiser) {
          denoiser.port.postMessage({ type: 'RESET' })
          head.connect(denoiser)
          head = denoiser
        }
        if (!clickBeforeDenoiser && clickSuppressor) {
          clickSuppressor.port.postMessage({ type: 'RESET' })
          head.connect(clickSuppressor)
          head = clickSuppressor
        }
        if (clickSuppressor) {
          disposeInputNoiseHints = installInputNoiseHints(clickSuppressor)
          disposeClickReport = observeClickSuppressor(clickSuppressor, setMicTestClicks)
        }
        if (voiceLeveler) {
          head.connect(voiceLeveler.node)
          voiceLeveler.node.connect(gain)
        } else {
          head.connect(gain)
        }
        if (limiter) {
          gain.connect(limiter)
          limiter.connect(analyser)
        } else {
          gain.connect(analyser)
        }
        // Гейт «только мой голос» — как и в звонке, после анализатора: измерять он должен
        // сигнал до собственного приглушения. Здесь он нужен, чтобы эффект можно было
        // услышать в «Прослушивать свой микрофон», а не только на словах собеседника.
        ownVoiceGate = effectiveOwnVoiceGate(
          ap.noiseSuppression,
          ap.ownVoiceOnly,
        ) && !androidAudioPath ? createOwnVoiceGate(ctx) : null
        // Прослушивание своего голоса — часть проверки: без слышимого результата
        // остаётся одна полоска уровня, по которой о звуке судить нельзя.
        const sink = ctx.createGain()
        sink.gain.value = 1
        sinkNodeRef.current = sink
        if (ownVoiceGate) {
          analyser.connect(ownVoiceGate.node)
          ownVoiceGate.node.connect(sink)
        } else {
          analyser.connect(sink)
        }
        if (denoiser) comfortNoise = createComfortNoise(ctx, sink)
        sink.connect(ctx.destination)
        const buf = new Uint8Array(analyser.fftSize)
        const bins = new Uint8Array(analyser.frequencyBinCount)
        const binHz = ctx.sampleRate / analyser.fftSize
        const pitchBuf = new Float32Array(pitchAnalyser.fftSize)
        const pitchBins = new Float32Array(pitchAnalyser.frequencyBinCount)
        const pitchRate = ctx.sampleRate
        const pitchBinHz = ctx.sampleRate / pitchAnalyser.fftSize
        const pitchTracker = new ToneTracker()
        // Замерено в браузере: 5.9 мс на вызов — треть кадра, поэтому раз в 4
        // кадра. Быстрее меняющееся число всё равно не прочитать.
        let pitchFrame = 0
        const tick = () => {
          analyser.getByteTimeDomainData(buf)
          let sum = 0
          for (const s of buf) { const n = (s - 128) / 128; sum += n * n }
          const rms = Math.sqrt(sum / buf.length)
          const now = performance.now()
          voiceLeveler?.update(rms, voiceRef.current.voiceTuning.micGain, now)
          comfortNoise?.update(rms, now)
          if (ownVoiceGate) {
            analyser.getByteFrequencyData(bins)
            ownVoiceGate.update({ level: rms, brightness: spectralBrightness(bins, binHz) }, now)
          }
          const level = Math.min(1, rms * 3) // визуальный масштаб
          if (meterRef.current) meterRef.current.style.width = `${Math.round(level * 100)}%`
          if (pitchFrame++ % 4 === 0) {
            // Порог теперь внутри ToneTracker и стоит на ПИКЕ окна: щелчок мыши
            // громкий (−44 dBFS), но короче полумиллисекунды, и по среднему за
            // 85 мс окно он не дотягивает до −67 — именно это и прятало его.
            pitchAnalyser.getFloatTimeDomainData(pitchBuf)
            pitchAnalyser.getFloatFrequencyData(pitchBins)
            setMicTestPitch(pitchTracker.update(pitchBuf, pitchBins, pitchRate, pitchBinHz))
          }
          raf = requestAnimationFrame(tick)
        }
        tick()
      } catch {
        /* нет доступа к микрофону — тест недоступен */
      }
    })()
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      gainNodeRef.current = null
      sinkNodeRef.current = null
      denoiser?.disconnect()
      smartnet?.dispose()
      clickSuppressor?.disconnect()
      disposeInputNoiseHints?.()
      disposeClickReport?.()
      voiceLeveler?.disconnect()
      comfortNoise?.stop()
      ownVoiceGate?.disconnect()
      stream?.getTracks().forEach((t) => t.stop())
      ctx?.close().catch(() => {})
      if (meterRef.current) meterRef.current.style.width = '0%'
      setMicTestPitch(null)
      setMicTestClicks(null)
    }
    // ap.echoCancellation в зависимостях нет намеренно: на захвате проверки эходав
    // выключен всегда, и переключение тумблера в настройках зря перезапускало бы поток.
  }, [tab, micTestOn, voice.micId, ap.noiseSuppression, ap.autoGainControl, ap.ownVoiceOnly, ap.clickSuppression, androidAudioPath, voiceCallActive])

  // Усиление и прослушивание применяем к живому тесту без пересоздания потока.
  useEffect(() => {
    if (gainNodeRef.current) gainNodeRef.current.gain.value = tuning.micGain / 100
  }, [tuning.micGain])

  // Захват клавиши рации: следующее нажатие становится клавишей.
  useEffect(() => {
    if (!capturingPtt || androidAudioPath) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      const v = voiceRef.current
      v.setVoiceTuning({ ...v.voiceTuning, pttKey: e.code })
      setCapturingPtt(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [capturingPtt, androidAudioPath])

  // Android WebView has no dependable global keyboard PTT, and TarnMedia keeps
  // its direct Android capture path open to preserve hardware echo cancellation.
  useEffect(() => {
    if (!androidAudioPath || tuning.inputMode !== 'ptt') return
    voice.setVoiceTuning({ ...tuning, inputMode: 'voice' })
  }, [androidAudioPath, tuning, voice])

  // Тест уровня живёт только на вкладке звука.
  useEffect(() => {
    if (tab !== 'voice') setMicTestOn(false)
  }, [tab])

  async function toggleNotifPref(key: 'notifyDm' | 'notifyMention' | 'notifyCall' | 'notifyEvent' | 'dndEnabled') {
    try {
      const d = await api.updateNotificationPrefs({ [key]: !user[key] }, token)
      onUserUpdate(d.user)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить настройки уведомлений')
    }
  }

  useEffect(() => {
    if (tab !== 'account' || hasRecoveryCode !== null) return
    api
      .keysMe(token)
      .then((keys) => setHasRecoveryCode(!!keys.recoveryEncPrivKey))
      .catch(() => setHasRecoveryCode(false))
  }, [tab, hasRecoveryCode, token])

  async function makeRecoveryCode() {
    if (recoveryBusy) return
    setRecoveryBusy(true)
    setRecoveryMsg('')
    setRecoveryCopied(false)
    try {
      const code = await createRecoveryCode()
      setFreshRecoveryCode(code)
      setHasRecoveryCode(true)
      // Выдан новый код — прежняя отметка о сохранении относилась к старому.
      markRecoveryCodeShown(user.id)
    } catch (e) {
      setRecoveryMsg(e instanceof Error ? e.message : 'Не удалось создать код восстановления')
    } finally {
      setRecoveryBusy(false)
    }
  }

  useEffect(() => {
    if (tab !== 'account') return
    let cancelled = false
    countRetiredOnServer().then((n) => { if (!cancelled) setRetiredCount(n) })
    // Тем же заходом выясняем, открывается ли переписка ключом этого устройства.
    inspectRewrapOutlook()
      .then((outlook) => { if (!cancelled) setKeyOutlook(outlook) })
      .catch(() => { /* сеть молчит — блок ввода кода просто не покажем */ })
    return () => { cancelled = true }
  }, [tab])

  // Код открывает прежний ключ и делает его ключом этого устройства. Отдельно от
  // отставных пар: там речь о переписке ДО смены ключа, здесь — о текущей, которую
  // человек не видит вовсе.
  async function submitCurrentUnlock(e: FormEvent) {
    e.preventDefault()
    if (currentBusy) return
    setCurrentBusy(true)
    setCurrentMsg('')
    try {
      await recoverWithCode(currentSecret)
      setCurrentSecret('')
      setCurrentMsg('Ключ восстановлен — обновляем, сейчас переписка откроется.')
      // Уже загруженные диалоги расшифровываются один раз при построении списка,
      // поэтому сами не перечитаются — как и при подъёме отставных ключей.
      window.setTimeout(() => window.location.reload(), 1200)
    } catch (err) {
      setCurrentMsg(err instanceof Error ? err.message : 'Не удалось открыть переписку этим кодом')
    } finally {
      setCurrentBusy(false)
    }
  }

  async function submitRetiredUnlock(e: FormEvent) {
    e.preventDefault()
    if (retiredBusy) return
    setRetiredBusy(true)
    setRetiredMsg('')
    try {
      const opened = await unlockRetiredKeys(retiredSecret)
      if (opened === 0) {
        setRetiredMsg('Не подошло. Это должен быть пароль, который стоял до смены ключа, или прежний код.')
        return
      }
      setRetiredSecret('')
      setRetiredOpened(retiredKeyCount())
      setRetiredMsg(`Открыто прежних ключей: ${opened}. Обновляем — сейчас старая переписка откроется.`)
      // Уже загруженные сообщения расшифровываются один раз при построении списка,
      // поэтому сами по себе они не перечитаются. Ключи сохранены в защищённом
      // хранилище и переживут перезагрузку — она и есть самый надёжный способ
      // перечитать сразу все открытые диалоги.
      window.setTimeout(() => window.location.reload(), 1200)
    } catch (err) {
      setRetiredMsg(err instanceof Error ? err.message : 'Не удалось открыть прежний ключ')
    } finally {
      setRetiredBusy(false)
    }
  }

  function downloadRecoveryCode() {
    if (!freshRecoveryCode) return
    const blob = new Blob([recoveryCodeFileContents(freshRecoveryCode, user.username)], {
      type: 'text/plain;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-recovery-${user.username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    // Отзываем не сразу: часть оболочек (Electron/WebView) читает поток уже после клика.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    markRecoveryCodeSaved(user.id)
  }

  async function submitPw(e: FormEvent) {
    e.preventDefault()
    if (pwNew.length < 6) {
      setPwMsg('Новый пароль — минимум 6 символов')
      return
    }
    setPwMsg('')
    try {
      // Готовим новый зашифрованный backup до запроса, но записываем его сервером
      // в той же БД-операции, что и новый passwordHash. Иначе сбой между двумя
      // запросами мог навсегда оставить backup зашифрованным старым паролем.
      const rewrap = await prepareRewrapForNewPassword(pwNew)
      const res = await api.changePassword(
        pwCur,
        pwNew,
        token,
        rewrap.encPrivKey,
        rewrap.pubKey,
        rewrap.escrowEncPrivKey,
        // Обычная смена пароля ротацию пары не делает никогда — согласие не посылаем.
        false,
        rewrap.umkPassword
      )
      // Сервер увеличил sessionVersion (отзыв старых токенов на других устройствах) и
      // выдал новый — сохраняем его, иначе эта же сессия вылетит на следующем запросе.
      if (res?.token) onTokenUpdate(res.token)
      // Медиа-токен тоже привязан к sessionVersion — без свежего картинки /uploads/ дадут 401
      if (res?.mediaToken) setMediaToken(res.mediaToken)
      setPwMsg(res?.mediaRevocationPending
        ? 'Пароль изменён. TarnMedia временно не подтвердил завершение старых звонков — новые подключения уже заблокированы.'
        : 'Пароль изменён ✓')
      setPwCur('')
      setPwNew('')
    } catch (e2) {
      setPwMsg(e2 instanceof Error ? e2.message : 'Не удалось сменить пароль')
    }
  }

  // Гость закрепляет аккаунт: задаёт свои логин и пароль, isGuest снимается. Дальше это
  // обычный аккаунт — можно входить с других устройств. Порядок как у смены пароля:
  // сначала свежие токены (sessionVersion вырос), потом перешифровка ключа E2EE.
  async function submitClaim(e: FormEvent) {
    e.preventDefault()
    if (claimBusy) return
    if (claimPw.length < 6) {
      setClaimMsg('Пароль — минимум 6 символов')
      return
    }
    setClaimMsg('')
    setClaimBusy(true)
    try {
      const rewrap = await prepareRewrapForNewPassword(claimPw)
      // pubKey едет вместе с encPrivKey: если пара родилась здесь (у гостя ключей ещё не
      // было), сервер обязан записать ОБЕ половины. Иначе в него шифровали бы старым
      // открытым ключом, к которому приватной части уже ни у кого нет.
      const res = await api.claimAccount(claimU.trim(), claimPw, token, rewrap.encPrivKey, rewrap.pubKey, rewrap.escrowEncPrivKey)
      if (res?.token) onTokenUpdate(res.token)
      if (res?.mediaToken) setMediaToken(res.mediaToken)
      // isGuest в ответе уже false — форма закрепления сменится обычной сменой пароля
      onUserUpdate(res.user)
      setClaimU('')
      setClaimPw('')
      setMsg(res?.mediaRevocationPending
        ? 'Аккаунт закреплён. TarnMedia временно не подтвердил завершение старых звонков.'
        : 'Аккаунт закреплён ✓ Теперь можно входить с любого устройства.')
    } catch (e2) {
      setClaimMsg(e2 instanceof Error ? e2.message : 'Не удалось закрепить аккаунт')
    } finally {
      setClaimBusy(false)
    }
  }

  async function unblock(id: string) {
    try {
      await api.unblockUser(id, token)
      setBlocked((prev) => prev?.filter((u) => u.id !== id) ?? null)
    } catch {
      /* игнор */
    }
  }
  async function doDeleteAccount(e: FormEvent) {
    e.preventDefault()
    if (!delPw || delBusy) return
    setDelBusy(true)
    setDelMsg('')
    try {
      await api.deleteAccount(delPw, token)
      onLogout() // аккаунта больше нет — выходим на экран входа
    } catch (e2) {
      setDelMsg(e2 instanceof Error ? e2.message : 'Не удалось удалить аккаунт')
      setDelBusy(false)
    }
  }

  const activeMeta = TABS.find((t) => t.id === tab)!

  async function checkAndroidUpdate() {
    setUpdateMessage('')
    const result = await androidUpdate.checkForUpdates(true)
    if (result === 'available') setUpdateMessage('Найдена новая версия — открылось окно обновления.')
    if (result === 'current') setUpdateMessage('У вас установлена последняя версия TarnVeil.')
    if (result === 'unsupported') setUpdateMessage('Проверка APK доступна только в приложении TarnVeil для Android.')
    if (result === 'error') setUpdateMessage(androidUpdate.error || 'Не удалось проверить обновления. Повторите позже.')
  }

  async function checkDesktopUpdate() {
    setUpdateMessage('')
    const result = await desktopUpdate.checkForUpdates(true)
    if (result === 'available') setUpdateMessage('Найдена новая версия — открылось окно обновления.')
    if (result === 'current') setUpdateMessage('У вас установлена последняя версия TarnVeil.')
    if (result === 'unsupported') setUpdateMessage('Проверка доступна только в приложении TarnVeil для Windows.')
    if (result === 'error') setUpdateMessage(desktopUpdate.error || 'Не удалось проверить обновления. Повторите позже.')
  }

  return (
    <>
      <Modal
        title="Настройки"
        onClose={onClose}
        width={720}
        className="settings-modal"
        overlayClassName="settings-overlay"
        portal
      >
      <div className="settings-layout">
        <nav className="settings-nav">
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              className={cx('settings-nav-btn', tab === t.id && 'active')}
              onClick={() => switchTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="settings-content">
          {/* На телефонном «Профиле» шапка не нужна: заголовок там и так скрыт
              (его дублирует подсвеченная вкладка), а подпись «Как вас видят другие»
              ничего не добавляет к аватару с именем прямо под ней. У остальных
              разделов подпись остаётся единственной поясняющей строкой. */}
          {!(narrow && tab === 'profile') && (
            <header className="settings-head">
              <h3>{activeMeta.label}</h3>
              <p>{activeMeta.sub}</p>
            </header>
          )}

          {/* Телефонный «Профиль» — отдельная раскладка: шапка с аватаром, разделы
              карточками и одна кнопка сохранения внизу. Десктопная версия ниже
              оставлена как была: узкая раскладка её не касается, и наоборот. */}
          {tab === 'profile' && narrow && (
            <div className="settings-panel prof-m">
              <input ref={avatarInput} type="file" accept="image/*" style={{ display: 'none' }} onChange={pickAvatar} />

              <div className="prof-m-head">
                <ExpandableAvatar name={user.displayName || user.username} url={user.avatarUrl} size={72} />
                <div className="prof-m-id">
                  <div className="prof-m-name">{user.displayName || user.username}</div>
                  {user.isGuest && <div className="prof-m-sub">Гостевой аккаунт</div>}
                </div>
                <div className="prof-m-head-actions">
                  <button
                    type="button"
                    className="prof-m-edit"
                    onClick={() => avatarInput.current?.click()}
                    disabled={avatarBusy}
                  >
                    <Icon name="edit" size={15} />
                    {avatarBusy ? 'Загрузка…' : 'Изменить'}
                  </button>
                  {/* Удаление аватара в макете не нарисовано, но терять его нельзя:
                      иначе поставленную картинку с телефона уже не снять. */}
                  {user.avatarUrl && (
                    <button type="button" className="prof-m-remove" onClick={removeAvatar} disabled={avatarBusy}>
                      Убрать
                    </button>
                  )}
                </div>
              </div>

              <section className="prof-m-card">
                <h4 className="prof-m-card-head">
                  <Icon name="friends" size={17} /> Личные данные
                </h4>
                <div className="prof-m-cell">
                  <label className="prof-m-cell-label" htmlFor="prof-m-nick">
                    Отображаемое имя
                  </label>
                  <input
                    id="prof-m-nick"
                    className="prof-m-cell-input"
                    value={nick}
                    onChange={(e) => setNick(e.target.value)}
                    placeholder={user.username}
                    maxLength={32}
                  />
                </div>
                <div className="prof-m-cell">
                  <span className="prof-m-cell-label">Ваш логин</span>
                  <span className="prof-m-cell-value">{loginRevealed ? user.username : 'Логин скрыт'}</span>
                  <button
                    type="button"
                    className="prof-m-cell-act"
                    aria-label="Показать и скопировать логин"
                    onClick={async () => {
                      const ok = await copyText(user.username)
                      setLoginRevealed(true)
                      setLoginCopied(ok)
                      if (!ok) setMsg('Не удалось скопировать — выделите логин и скопируйте вручную')
                    }}
                  >
                    <Icon name={loginCopied ? 'check' : 'copy'} size={18} />
                  </button>
                </div>
              </section>

              <section className="prof-m-card">
                <h4 className="prof-m-card-head">
                  <Icon name="smile" size={17} /> Статус
                </h4>
                <input
                  className="prof-m-status"
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value)}
                  placeholder="Чем занят?"
                  maxLength={80}
                />
                <div className="prof-m-tiles">
                  {STATUS_PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      className={cx('prof-m-tile', statusDraft === p.value && 'active')}
                      // Повторное нажатие снимает выбор — это и есть «очистить»,
                      // отдельной кнопки для него в макете нет.
                      onClick={() => setStatusDraft(statusDraft === p.value ? '' : p.value)}
                      aria-pressed={statusDraft === p.value}
                    >
                      <Icon name={p.icon} size={20} />
                      <span>{p.label}</span>
                    </button>
                  ))}
                </div>
              </section>

              <button
                type="button"
                className="prof-m-save"
                onClick={() => void saveProfile()}
                disabled={!profileDirty || profileBusy}
              >
                <Icon name="check" size={18} />
                {profileBusy ? 'Сохраняем…' : 'Сохранить изменения'}
              </button>
            </div>
          )}

          {tab === 'profile' && !narrow && (
            <div className="settings-panel">
              <label className="settings-label">Аватар</label>
              <div className="settings-av-wrap">
                <ExpandableAvatar name={user.displayName || user.username} url={user.avatarUrl} size={64} />
                <div className="settings-av-actions">
                  <input ref={avatarInput} type="file" accept="image/*" style={{ display: 'none' }} onChange={pickAvatar} />
                  <button type="button" className="primary small" onClick={() => avatarInput.current?.click()} disabled={avatarBusy}>
                    {avatarBusy ? 'Загрузка…' : 'Загрузить картинку'}
                  </button>
                  {user.avatarUrl && (
                    <button type="button" className="ghost-btn" onClick={removeAvatar} disabled={avatarBusy}>
                      Убрать
                    </button>
                  )}
                </div>
              </div>

              <label className="settings-label">Отображаемое имя</label>
              <div className="settings-row">
                <input
                  className="set-input"
                  value={nick}
                  onChange={(e) => setNick(e.target.value)}
                  placeholder={user.username}
                  maxLength={32}
                />
                <button type="button" className="primary small" onClick={saveNick}>
                  Сохранить
                </button>
              </div>
              <label className="settings-label">Ваш логин</label>
              {/* Отдельным блоком, а не строчкой подсказки: логин отдают другу, чтобы он
                  нашёл вас по нему, и выцеливать его мышкой из середины предложения
                  неудобно. До нажатия логин скрыт — как в карточке профиля и в меню
                  пользователя; после нажатия он копируется и появляется здесь же,
                  выделяемый целиком одним движением. */}
              <div className="settings-login">
                {loginRevealed ? (
                  <code className="settings-login-value">{user.username}</code>
                ) : (
                  <span className="settings-login-hidden">Логин скрыт</span>
                )}
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={async () => {
                    const ok = await copyText(user.username)
                    // Раскрываем и при неудаче: подсказка ниже предлагает выделить
                    // логин руками, а выделять было бы нечего.
                    setLoginRevealed(true)
                    setLoginCopied(ok)
                    if (!ok) setMsg('Не удалось скопировать — выделите логин и скопируйте вручную')
                  }}
                >
                  {loginCopied ? 'Скопировано ✓' : loginRevealed ? 'Скопировать' : 'Показать и скопировать'}
                </button>
              </div>
              <div className="settings-hint">
                По нему вас найдут в поиске и добавят в друзья
                {user.isGuest && ' · гостевой аккаунт'}
              </div>

              <label className="settings-label">Статус</label>
              <div className="settings-row">
                <input
                  className="set-input"
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveStatus()
                  }}
                  placeholder="Чем занят?"
                  maxLength={80}
                />
                <button type="button" className="primary small" onClick={() => void saveStatus()}>
                  Сохранить
                </button>
              </div>
              <div className="settings-chips">
                {STATUS_PRESETS.map((p) => (
                  <button type="button" key={p.value} className="ghost-btn" onClick={() => setStatusDraft(p.value)}>
                    {p.value}
                  </button>
                ))}
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setStatusDraft('')
                    void saveStatus('')
                  }}
                >
                  Очистить
                </button>
              </div>
              <div className="settings-hint">Виден другим, пока вы в сети</div>
            </div>
          )}

          {tab === 'voice' && (
            <div className="settings-panel">
              <label className="settings-label">Микрофон</label>
              <select className="settings-select" value={voice.micId} onChange={(e) => voice.setMicId(e.target.value)}>
                <option value="">По умолчанию</option>
                {mics.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Микрофон ' + d.deviceId.slice(0, 6)}
                  </option>
                ))}
              </select>

              <label className="settings-label">Динамик</label>
              <select className="settings-select" value={voice.spkId} onChange={(e) => voice.setSpkId(e.target.value)}>
                <option value="">По умолчанию</option>
                {spks.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Динамик ' + d.deviceId.slice(0, 6)}
                  </option>
                ))}
              </select>

              <label className="settings-label">Шумоподавление</label>
              {/* Один взаимоисключающий режим, а не набор тумблеров: браузерный и нейросетевой шумодав
                  нельзя включать вместе — второй получал бы уже перекроенный первым звук. */}
              <div className="settings-seg">
                {androidAudioPath ? (
                  <button type="button" className="settings-seg-btn active" disabled>
                    Системное
                  </button>
                ) : (
                  NOISE_MODES.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      className={cx('settings-seg-btn', ap.noiseSuppression === m.value && 'active')}
                      onClick={() => voice.setAudioProcessing({ ...ap, noiseSuppression: m.value })}
                    >
                      {m.label}
                    </button>
                  ))
                )}
              </div>
              <div className="settings-hint">{noiseHint}</div>

              <label className="settings-label">Обработка микрофона</label>
              <div className="settings-toggles">
                {!androidAudioPath && !hasIntegratedNoiseFeatures(ap.noiseSuppression) && (
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Приглушать дальние голоса (экспериментально)</span>
                      <span className="toggle-sub">
                        В паузах приглушает тихие и далёкие источники по уровню и спектру. Это не распознавание
                        владельца голоса: близкий телевизор или человек рядом тоже может пройти
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={ap.ownVoiceOnly}
                      onChange={() => voice.setAudioProcessing({ ...ap, ownVoiceOnly: !ap.ownVoiceOnly })}
                    />
                  </label>
                )}
                {!androidAudioPath && !hasIntegratedNoiseFeatures(ap.noiseSuppression) && (
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Подавление щелчков</span>
                      <span className="toggle-sub">
                        {clickHint}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={effectiveClickSuppression(
                        ap.noiseSuppression,
                        ap.clickSuppression,
                      )}
                      onChange={() => voice.setAudioProcessing({ ...ap, clickSuppression: !ap.clickSuppression })}
                    />
                  </label>
                )}
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Эхоподавление</span>
                    <span className="toggle-sub">Убирает эхо от динамиков, попавшее в микрофон</span>
                  </span>
                  <input
                    type="checkbox"
                    className="toggle-switch"
                    checked={ap.echoCancellation}
                    disabled={androidAudioPath}
                    onChange={() => toggleProc('echoCancellation')}
                  />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Автоусиление громкости</span>
                    <span className="toggle-sub">Выравнивает громкость, если говоришь тихо или громко</span>
                  </span>
                  <input
                    type="checkbox"
                    className="toggle-switch"
                    checked={ap.autoGainControl}
                    disabled={androidAudioPath}
                    onChange={() => toggleProc('autoGainControl')}
                  />
                </label>
              </div>
              <div className="settings-hint">
                {androidAudioPath
                  ? 'Системная обработка закреплена за прямой дорожкой микрофона и применяется во всех звонках и голосовых комнатах'
                  : 'Применяется сразу; при активном звонке микрофон может кратко перезапуститься'}
                {/* Честно про предел: пока ты говоришь, канал открыт целиком, и чужой голос
                    под твоим голосом никуда не денется — убирается только то, что слышно в паузах. */}
                {!androidAudioPath && ap.ownVoiceOnly && (
                  <> Приглушение дальних голосов работает в паузах: пока говоришь сам, звук уходит как есть.</>
                )}
              </div>

              <label className="settings-label">Режим микрофона</label>
              <div className="settings-seg">
                <button
                  type="button"
                  className={cx('settings-seg-btn', tuning.inputMode === 'voice' && 'active')}
                  onClick={() => voice.setVoiceTuning({ ...tuning, inputMode: 'voice' })}
                >
                  {androidAudioPath ? 'Открытый микрофон' : 'Активация голосом'}
                </button>
                {!androidAudioPath && (
                  <button
                    type="button"
                    className={cx('settings-seg-btn', tuning.inputMode === 'ptt' && 'active')}
                    onClick={() => voice.setVoiceTuning({ ...tuning, inputMode: 'ptt' })}
                  >
                    Рация
                  </button>
                )}
              </div>

              {androidAudioPath && (
                <div className="settings-hint">
                  На телефоне или планшете используется прямой микрофон с системным эхоподавлением. Рация, VAD и программное усиление здесь отключены, чтобы не потерять звук в звонке.
                </div>
              )}

              {!androidAudioPath && tuning.inputMode === 'voice' && (
                <>
                  <label className="settings-label">
                    Порог активации: {tuning.vadThreshold === 0 ? 'выкл (передавать всегда)' : `${tuning.vadThreshold}%`}
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    className="settings-range"
                    value={tuning.vadThreshold}
                    onChange={(e) => voice.setVoiceTuning({ ...tuning, vadThreshold: Number(e.target.value) })}
                  />
                  <div className="settings-hint">
                    Микрофон открывается, когда громкость выше порога. 0 — передавать всегда, выше нуля — тихие
                    звуки не уходят собеседникам.
                    {/* Компромисс «прямой путь против активации» есть только при браузерном шумодаве:
                        умный и так живёт в графе Web Audio, порог там ничего не меняет. */}
                    {!isNeuralMode(ap.noiseSuppression) && (
                      <> При нулевом пороге звук идёт напрямую и браузерное шумоподавление работает в полную
                        силу; выше нуля обработка идёт внутри приложения, и шумодав чуть слабее.</>
                    )}
                  </div>
                </>
              )}

              {!androidAudioPath && tuning.inputMode === 'ptt' && (
                <>
                  <label className="settings-label">Клавиша рации</label>
                  <div className="settings-row">
                    <button
                      type="button"
                      className={cx('ghost-btn', capturingPtt && 'active')}
                      onClick={() => setCapturingPtt(true)}
                    >
                      {capturingPtt ? 'Нажмите клавишу…' : formatKeyLabel(tuning.pttKey)}
                    </button>
                  </div>
                  <div className="settings-hint">Пока клавиша зажата — вас слышно. Работает на десктопе и в браузере.</div>
                </>
              )}

              {!androidAudioPath && (
                <>
                  <label className="settings-label">Громкость микрофона: {tuning.micGain}%</label>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    className="settings-range"
                    value={tuning.micGain}
                    onChange={(e) => voice.setVoiceTuning({ ...tuning, micGain: Number(e.target.value) })}
                  />
                </>
              )}

              <label className="settings-label">Тест микрофона</label>
              <div className="settings-row">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setMicTestOn((v) => !v)}
                  disabled={androidAudioPath && voiceCallActive}
                >
                  {micTestOn ? 'Остановить' : 'Проверить'}
                </button>
                <div className="mic-meter" aria-hidden>
                  <div className="mic-meter-fill" ref={meterRef} />
                  {tuning.inputMode === 'voice' && tuning.vadThreshold > 0 && (
                    <div className="mic-meter-threshold" style={{ left: `${Math.min(100, tuning.vadThreshold * 0.75)}%` }} />
                  )}
                </div>
                {micTestOn && (
                  <div
                    className={`mic-pitch${micTestPitch && !micTestPitch.pitched ? ' is-noise' : ''}`}
                    aria-live="off"
                    // Тон и шум показываются по-разному намеренно: 5 кГц от щелчка
                    // и 5 кГц от свиста — не одно и то же утверждение.
                    title={
                      micTestPitch?.pitched
                        ? 'Основной тон'
                        : micTestPitch
                          ? 'Звук без выраженного тона — показан центр его энергии'
                          : undefined
                    }
                  >
                    {micTestPitch ? formatTone(micTestPitch) : '— Гц'}
                  </div>
                )}
                {micTestOn && micTestClickSuppressor && (
                  <div
                    className={`mic-pitch${micTestClicks?.repairs ? ' is-clicks' : ''}`}
                    aria-live="off"
                    title={
                      micTestClicks?.lagMs != null
                        ? `Микрофон подтвердил щелчки сам, и по ним измерено, `
                          + `насколько нажатие опережает свой звук: ${micTestClicks.lagMs.toFixed(0)} мс. `
                          + `По этой величине ставятся остальные ремонты.`
                        : 'Сколько щелчков подавитель убрал с начала проверки. '
                          + 'Пощёлкайте мышью или постучите по клавишам.'
                    }
                  >
                    {`🖱 ${micTestClicks?.repairs ?? 0}`}
                    {micTestClicks?.lagMs != null ? ` · ${micTestClicks.lagMs.toFixed(0)} мс` : ''}
                  </div>
                )}
              </div>
              <div className="settings-hint">
                Скажите что-нибудь — услышите себя со всеми включёнными фильтрами и увидите уровень.
                {micTestOn ? ' Число справа — частота: точная для голоса и «≈» для звуков без тона, вроде щелчка мыши. Снимается с микрофона до фильтров, иначе шумодав убирает щелчок раньше, чем его видно.' : ''}
                {micTestOn && micTestClickSuppressor
                  ? ' Рядом со значком мыши — сколько щелчков убрано за проверку: пощёлкайте мышью или постучите по клавишам, и счётчик пойдёт.'
                    + (micTestClicks?.lagMs != null
                      ? ` Второе число — насколько нажатие опережает свой же звук на этом компьютере (${micTestClicks.lagMs.toFixed(0)} мс): измерено по вашим щелчкам, по нему ставятся остальные ремонты.`
                      : ' Второе число появится после нескольких щелчков погромче — это задержка вашего микрофона, и по ней подавитель наводит ремонт на щелчки, которые сам расслышать не может.')
                  : ''}
                {tuning.inputMode === 'voice' && tuning.vadThreshold > 0 ? ' Метка — порог активации.' : ''}
                {micTestOn ? ' 🎧 Используйте наушники, чтобы избежать эха.' : ''}
                {micTestOn && !androidAudioPath
                  ? ' На время проверки эхоподавление выключено: иначе оно принимает ваш же монитор за эхо и режет голос обрывками. В звонке оно работает как настроено.'
                  : ''}
                {' '}Тонкая настройка работает на новом голосовом движке (TarnMedia).
                {androidAudioPath && voiceCallActive ? ' Во время активного звонка тест отключён, чтобы не захватывать микрофон второй раз.' : ''}
              </div>
            </div>
          )}

          {tab === 'notifications' && (
            <div className="settings-panel">
              <label className="settings-label">Push-уведомления</label>
              <div className="settings-toggles">
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Личные сообщения</span>
                    <span className="toggle-sub">Push, когда пишут в личку, а ты не в сети</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyDm ?? true} onChange={() => toggleNotifPref('notifyDm')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Упоминания</span>
                    <span className="toggle-sub">Push на @упоминания в сообществах</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyMention ?? true} onChange={() => toggleNotifPref('notifyMention')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Звонки</span>
                    <span className="toggle-sub">Push на входящий звонок</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyCall ?? true} onChange={() => toggleNotifPref('notifyCall')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">События</span>
                    <span className="toggle-sub">Напоминание за 15 минут до начала встречи сообщества</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyEvent ?? true} onChange={() => toggleNotifPref('notifyEvent')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Не беспокоить</span>
                    <span className="toggle-sub">Отключает все push-уведомления, независимо от настроек выше</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.dndEnabled ?? false} onChange={() => toggleNotifPref('dndEnabled')} />
                </label>
              </div>
            </div>
          )}

          {tab === 'language' && (
            <div className="settings-panel">
              <label className="settings-label">Язык интерфейса</label>
              <LanguageSwitcher />

              <label className="settings-label">Перевод сообщений</label>
              {!translation.supported ? (
                // Молча показывать выключенный тумблер нельзя: человек будет думать, что
                // сломалось у него. Причина в браузере, и сказать про неё надо прямо.
                <div className="settings-hint">
                  Этот браузер не умеет переводить на устройстве. Перевод работает в Chrome и Edge,
                  в приложении для Windows и в приложении для Android.
                </div>
              ) : (
                <>
                  <div className="settings-toggles">
                    <label className="toggle-row">
                      <span className="toggle-text">
                        <span className="toggle-title">Переводить входящие</span>
                        <span className="toggle-sub">
                          Сообщения на других языках показываются на вашем; оригинал открывается по клику
                        </span>
                      </span>
                      <input
                        type="checkbox"
                        className="toggle-switch"
                        checked={translation.enabled}
                        onChange={(e) => translation.setEnabled(e.target.checked)}
                      />
                    </label>
                  </div>

                  <label className="settings-label">Переводить на</label>
                  <select
                    className="settings-select"
                    value={translation.targetOverride ?? ''}
                    onChange={(e) => translation.setTargetOverride(e.target.value || null)}
                  >
                    <option value="">Как язык интерфейса</option>
                    {TRANSLATION_LANGUAGES.map((item) => (
                      <option key={item.code} value={item.code}>
                        {languageName(item.code, language)}
                      </option>
                    ))}
                  </select>
                  <div className="settings-hint">
                    Перевод считается на самом устройстве — текст переписки никуда не отправляется.
                    Для каждой пары языков браузер один раз скачивает модель: при первом таком
                    сообщении под ним появится кнопка «Перевести». Ваши собственные сообщения
                    остаются как написаны: их переводит у себя тот, кто читает.
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'privacy' && (
            <div className="settings-panel">
              <label className="settings-label">Заблокированные пользователи</label>
              {blocked === null && <div className="settings-hint">Загрузка…</div>}
              {blocked !== null && blocked.length === 0 && (
                <div className="settings-hint">Вы никого не заблокировали</div>
              )}
              {blocked !== null && blocked.length > 0 && (
                <div className="admin-user-list">
                  {blocked.map((u) => (
                    <div className="admin-user-row" key={u.id}>
                      <Avatar name={u.displayName || u.username} url={u.avatarUrl} size={32} />
                      <div className="au-meta">
                        <div className="au-name">{u.displayName || u.username}</div>
                        <div className="au-stats">@{u.username}</div>
                      </div>
                      <button className="ghost-btn small" onClick={() => unblock(u.id)}>
                        Разблокировать
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <label className="settings-label">О приложении</label>
              <div className="settings-hint">
                {/* Абсолютный адрес: в Electron/Android относительный /privacy.html вёл бы
                    в никуда. Путь зависит от языка: статическая страница живёт вне React */}
                <a
                  href={`${appOrigin()}${privacyPolicyPath(language)}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--brand)', fontWeight: 600 }}
                >
                  Политика конфиденциальности
                </a>
              </div>
            </div>
          )}

          {tab === 'updates' && (
            <div className="settings-panel">
              {IS_DESKTOP ? (
                <>
                  <label className="settings-label">Версия TarnVeil для Windows</label>
                  <div className="settings-update-card">
                    <div>
                      <strong>{desktopUpdate.installedVersion ? `Установлена версия ${desktopUpdate.installedVersion}` : 'Проверка версии приложения'}</strong>
                      <span>
                        {desktopUpdate.supported
                          ? 'Можно вручную проверить обновление, даже если раньше вы отказались от установки.'
                          : 'Обновления в этой сборке недоступны.'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="primary small"
                      disabled={desktopUpdate.checking || desktopUpdate.installing || !desktopUpdate.supported}
                      onClick={() => void checkDesktopUpdate()}
                    >
                      {desktopUpdate.checking ? 'Проверяем…' : 'Проверить обновления'}
                    </button>
                  </div>
                  {desktopUpdate.installing && desktopUpdate.progress && (
                    <div className="settings-update-progress">
                      <span>Загрузка обновления</span>
                      <b>{desktopUpdate.progress.percent}%</b>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <label className="settings-label">Версия TarnVeil для Android</label>
                  <div className="settings-update-card">
                    <div>
                      <strong>{androidUpdate.installedVersion ? `Установлена версия ${androidUpdate.installedVersion}` : 'Проверка версии приложения'}</strong>
                      <span>
                        {androidUpdate.supported
                          ? 'Можно вручную проверить обновление, даже если раньше вы отказались от установки.'
                          : 'Откройте этот раздел в приложении TarnVeil на Android или Windows.'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="primary small"
                      disabled={androidUpdate.checking || androidUpdate.installing || !androidUpdate.supported}
                      onClick={() => void checkAndroidUpdate()}
                    >
                      {androidUpdate.checking ? 'Проверяем…' : 'Проверить обновления'}
                    </button>
                  </div>
                  {androidUpdate.installing && androidUpdate.progress && (
                    <div className="settings-update-progress">
                      <span>Загрузка обновления</span>
                      <b>{androidUpdate.progress.percent}%</b>
                    </div>
                  )}
                </>
              )}
              {updateMessage && <div className="settings-hint settings-update-message">{updateMessage}</div>}

              <div className="settings-hint" style={{ marginTop: 16 }}>
                Что изменилось в этой и прошлых версиях — в разделе{' '}
                <button type="button" className="settings-linkish" onClick={() => switchTab('about')}>
                  «Что нового»
                </button>
                .
              </div>
            </div>
          )}

          {tab === 'about' && (
            <div className="settings-panel">
              {/* «О приложении»: что установлено у пользователя и что крутится на сервере.
                  Кнопка копирует обе строки — чтобы в поддержку присылали факты, а не «последняя». */}
              <label className="settings-label">О приложении</label>
              <div className="settings-about">
                <div className="settings-about-row">
                  <span>Приложение</span>
                  <b>{clientVersion || '—'} · {PLATFORM_LABEL}</b>
                </div>
                <div className="settings-about-row">
                  <span>Сервер</span>
                  <b>
                    {serverBuild === null
                      ? 'спрашиваем…'
                      : serverBuild.version
                        ? `${serverBuild.version}${serverBuild.commit ? ` · ${serverBuild.commit}` : ''}`
                        : 'неизвестно'}
                  </b>
                </div>
                {serverBuild?.startedAt && (
                  <div className="settings-about-row">
                    <span>Перезапущен</span>
                    <b>{formatAgo(serverBuild.startedAt)}</b>
                  </div>
                )}
                {/* именно .primary.small: .fr-btn описан в CSS страниц друзей/сообществ,
                    а он в настройках может быть ещё не загружен (lazy-чанки) */}
                <button type="button" className="primary small" onClick={() => void copyAbout()}>
                  {aboutCopied ? 'Скопировано ✓' : 'Скопировать для поддержки'}
                </button>
              </div>

              {/* История версий: заголовок-кнопка раскрывает список изменений релиза.
                  Раскрыта та версия, что стоит у пользователя, — см. загрузку выше. */}
              <label className="settings-label" style={{ marginTop: 20 }}>История версий</label>
              {changelog === null ? (
                <div className="settings-hint">Загружаем…</div>
              ) : changelog.length === 0 ? (
                <div className="settings-hint">История версий недоступна.</div>
              ) : (
                <div className="settings-changelog">
                  {changelog.map((rel) => {
                    const open = openReleases.has(rel.version)
                    const installed = rel.version === clientVersion
                    return (
                      <div key={rel.version} className={cx('settings-release', open && 'open')}>
                        <button
                          type="button"
                          className="settings-release-head"
                          aria-expanded={open}
                          onClick={() =>
                            setOpenReleases((prev) => {
                              const next = new Set(prev)
                              if (!next.delete(rel.version)) next.add(rel.version)
                              return next
                            })
                          }
                        >
                          <Icon name="chevron-right" size={14} className="settings-release-chevron" />
                          <b>Версия {rel.version}</b>
                          {installed && <span className="settings-release-badge">установлена</span>}
                          <span className="settings-release-date">{formatReleaseDate(rel.date)}</span>
                        </button>
                        {open && (
                          <ul className="settings-release-notes">
                            {rel.notes.map((n, i) => (
                              <li key={i}>{n}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'account' && (
            <div className="settings-panel">
              {user.isGuest ? (
                <>
                  <label className="settings-label">Закрепить аккаунт</label>
                  <div className="settings-hint">
                    Аккаунт гостевой: он живёт только на этом устройстве, и войти в него на другом
                    (или после чистки браузера) нельзя. Задай свои логин и пароль — аккаунт со всей
                    перепиской останется за тобой.
                  </div>
                  <form className="set-pw-form" onSubmit={submitClaim}>
                    <input
                      className="set-input"
                      placeholder="Логин (для входа)"
                      value={claimU}
                      onChange={(e) => setClaimU(e.target.value)}
                      autoComplete="username"
                    />
                    <input
                      type="password"
                      className="set-input"
                      placeholder="Пароль (мин. 6 символов)"
                      value={claimPw}
                      onChange={(e) => setClaimPw(e.target.value)}
                      autoComplete="new-password"
                    />
                    <button type="submit" className="primary small" disabled={claimBusy}>
                      {claimBusy ? 'Сохраняем…' : 'Закрепить аккаунт'}
                    </button>
                    {claimMsg && <div className="add-friend-msg">{claimMsg}</div>}
                  </form>
                </>
              ) : (
                <>
                  <label className="settings-label">Код восстановления</label>
                  <div className="settings-hint">
                    Открывает вашу личную переписку, если пароль забыт и вы заходите с нового
                    устройства. Показывается один раз — сохраните его вне приложения. Сервер код
                    не видит и подобрать не может.
                  </div>
                  {freshRecoveryCode ? (
                    <div className="set-recovery-code">
                      <code>{freshRecoveryCode}</code>
                      {/* Файл первым и основной кнопкой: скопированный в буфер код теряется
                          при следующем копировании, а файл доживает до нужного момента. */}
                      <button type="button" className="primary small" onClick={downloadRecoveryCode}>
                        Скачать файлом
                      </button>
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={async () => {
                          const copied = await copyText(freshRecoveryCode)
                          setRecoveryCopied(copied)
                          if (copied) markRecoveryCodeSaved(user.id)
                        }}
                      >
                        {recoveryCopied ? 'Скопировано ✓' : 'Копировать'}
                      </button>
                      <button type="button" className="ghost-btn" onClick={() => setFreshRecoveryCode('')}>
                        Я сохранил
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="ghost-btn" onClick={makeRecoveryCode} disabled={recoveryBusy}>
                      {recoveryBusy
                        ? 'Создаём…'
                        : hasRecoveryCode
                          ? 'Создать новый код (прежний перестанет работать)'
                          : 'Создать код восстановления'}
                    </button>
                  )}
                  {recoveryMsg && <div className="add-friend-msg">{recoveryMsg}</div>}

                  {/* Ввод кода для ТЕКУЩЕЙ пары. До этого единственным местом ввода был
                      экран обязательной смены пароля, поэтому код, выданный
                      администратором без сброса, человеку было просто некуда деть.
                      Показываем, только когда ключа на устройстве действительно нет:
                      всем остальным это лишний повод для тревоги. */}
                  {keyOutlook && keyOutlook.hasHistory && !keyOutlook.keepsHistory && (
                    <>
                      <label className="settings-label">Доступ к личной переписке</label>
                      <div className="settings-hint">
                        На этом устройстве нет ключа от вашей переписки — старые сообщения не
                        открываются. Введите код восстановления: свой или тот, что выдал
                        администратор. Пароль при этом менять не нужно.
                      </div>
                      <form className="set-pw-form" onSubmit={submitCurrentUnlock}>
                        <input
                          type="password"
                          className="set-input"
                          placeholder="Код восстановления"
                          value={currentSecret}
                          onChange={(e) => setCurrentSecret(e.target.value)}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <button type="submit" className="ghost-btn" disabled={currentBusy || !currentSecret.trim()}>
                          {currentBusy ? 'Открываем…' : 'Открыть переписку'}
                        </button>
                      </form>
                      {currentMsg && <div className="add-friend-msg">{currentMsg}</div>}
                    </>
                  )}

                  {/* Блок появляется, только если на сервере есть отставные пары: у
                      большинства их нет никогда, и место занимать незачем. */}
                  {retiredCount > 0 && (
                    <>
                      <label className="settings-label">Переписка под прежним ключом</label>
                      <div className="settings-hint">
                        {retiredOpened > 0
                          ? 'Прежний ключ поднят — старые сообщения читаются. До перезагрузки приложения.'
                          : `У вас ${retiredCount === 1 ? 'есть переписка' : 'есть переписки'}, зашифрованная ключом, который сменился. Введите пароль, который был у вас тогда, или прежний код восстановления — старые сообщения откроются.`}
                      </div>
                      {retiredOpened === 0 && (
                        <form className="set-pw-form" onSubmit={submitRetiredUnlock}>
                          <input
                            type="password"
                            className="set-input"
                            placeholder="Прежний пароль или код восстановления"
                            value={retiredSecret}
                            onChange={(e) => setRetiredSecret(e.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <button type="submit" className="ghost-btn" disabled={retiredBusy || !retiredSecret.trim()}>
                            {retiredBusy ? 'Открываем…' : 'Открыть старую переписку'}
                          </button>
                        </form>
                      )}
                      {retiredMsg && <div className="add-friend-msg">{retiredMsg}</div>}
                    </>
                  )}

                  <label className="settings-label">Смена пароля</label>
                  <form className="set-pw-form" onSubmit={submitPw}>
                    <input
                      type="password"
                      className="set-input"
                      placeholder="Текущий пароль"
                      value={pwCur}
                      onChange={(e) => setPwCur(e.target.value)}
                      autoComplete="current-password"
                    />
                    <input
                      type="password"
                      className="set-input"
                      placeholder="Новый пароль (мин. 6 символов)"
                      value={pwNew}
                      onChange={(e) => setPwNew(e.target.value)}
                      autoComplete="new-password"
                    />
                    <button type="submit" className="primary small">
                      Сохранить пароль
                    </button>
                    {pwMsg && <div className="add-friend-msg">{pwMsg}</div>}
                  </form>
                </>
              )}

              <label className="settings-label">Устройства с активным входом</label>
              <div className="settings-hint">
                Здесь видно, откуда выполнен вход в аккаунт. Если какое-то устройство вам
                незнакомо — завершите его вход и смените пароль.
              </div>
              {sessions === null && <div className="settings-hint">Загрузка…</div>}
              {sessions !== null && sessions.length === 0 && (
                <div className="settings-hint">Активных входов не найдено</div>
              )}
              {sessions !== null && sessions.length > 0 && (
                <div className="admin-user-list">
                  {sessions.map((s) => (
                    <div className="admin-user-row" key={s.id}>
                      <Icon name={s.current ? 'shield' : 'leave'} size={20} />
                      <div className="au-meta">
                        <div className="au-name">
                          {s.device}
                          {s.current && <span className="settings-badge">это устройство</span>}
                        </div>
                        <div className="au-stats">
                          {s.ip ? `${s.ip} · ` : ''}
                          был активен {formatAgo(s.lastSeenAt)}
                        </div>
                      </div>
                      {!s.current && (
                        <button className="ghost-btn small" onClick={() => void revokeSession(s.id)}>
                          Завершить
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {sessions !== null && sessions.some((s) => !s.current) && (
                <div className="settings-actions">
                  <button
                    type="button"
                    className="ghost-btn settings-action-btn"
                    onClick={() => void revokeOtherSessions()}
                  >
                    <Icon name="leave" size={16} /> Выйти на других устройствах
                  </button>
                </div>
              )}
              {sessionsMsg && <div className="add-friend-msg">{sessionsMsg}</div>}

              <label className="settings-label">Сессия</label>
              <div className="settings-actions">
                {user.isAdmin && (
                  <button
                    type="button"
                    className="primary settings-action-btn"
                    onClick={() => {
                      onClose()
                      nav('/admin')
                    }}
                  >
                    <Icon name="shield" size={16} /> Админ-панель
                  </button>
                )}
                <button
                  type="button"
                  className="btn-danger settings-action-btn"
                  onClick={() => (user.isGuest ? setGuestLogoutOpen(true) : onLogout())}
                >
                  <Icon name="leave" size={16} /> Выйти из аккаунта
                </button>
              </div>

              {/* Гостю удаление недоступно: подтверждение требует пароль, которого гость не знает.
                  Терять нечего и так — выход без закрепления навсегда закрывает аккаунт. */}
              {!user.isGuest && (
                <div className="settings-danger-zone">
                  <button type="button" className="btn-danger settings-action-btn" onClick={() => setDelOpen((o) => !o)}>
                    <Icon name="trash" size={16} /> Удалить аккаунт
                  </button>
                  {delOpen && (
                    <form className="set-pw-form" onSubmit={doDeleteAccount}>
                      <div className="settings-hint">
                        Удаление аккаунта необратимо: пропадут ваши сообщения, личные диалоги, созданные
                        сообщества и все данные.
                      </div>
                      <input
                        type="password"
                        className="set-input"
                        placeholder="Подтвердите паролем"
                        value={delPw}
                        onChange={(e) => setDelPw(e.target.value)}
                        autoComplete="current-password"
                      />
                      <button type="submit" className="btn-danger small" disabled={delBusy}>
                        {delBusy ? 'Удаление…' : 'Удалить навсегда'}
                      </button>
                      {delMsg && <div className="add-friend-msg">{delMsg}</div>}
                    </form>
                  )}
                </div>
              )}
            </div>
          )}

          {msg && <div className="add-friend-msg" style={{ marginTop: 10 }}>{msg}</div>}
        </div>
      </div>
      </Modal>
      {avatarCropFile && (
        <AvatarCropModal
          file={avatarCropFile}
          onClose={() => setAvatarCropFile(null)}
          onApply={(file) => void uploadAvatar(file)}
        />
      )}
      {guestLogoutOpen && <GuestLogoutConfirm onConfirm={onLogout} onClose={() => setGuestLogoutOpen(false)} />}
    </>
  )
}
