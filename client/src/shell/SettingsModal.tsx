import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import AvatarCropModal from '../components/AvatarCropModal'
import { Icon } from '../components/ui/Icon'
import { confirmDialog } from '../components/ui/Dialogs'
import { api, appOrigin, setMediaToken, IS_DESKTOP, IS_ELECTRON, IS_TAURI } from '../lib/net/api'
import { formatAgo } from '../lib/format'
import { MAX_IMAGE_UPLOAD_BYTES, imageTooLargeMessage } from '../lib/uploadLimits'
import {
  countRetiredOnServer,
  createRecoveryCode,
  hasSecretKeysLocally,
  inspectRewrapOutlook,
  prepareRewrapForNewPassword,
  recoverWithCode,
  recoveryCodeFileContents,
  retiredKeyCount,
  rotateSecretRecoveryCode,
  secretRecoveryCodeFileContents,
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
import { readVoicePacketDuration, saveVoicePacketDuration } from '../lib/net/voicePacketDuration'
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
} from '../lib/audio/audioTuning'
import { createDeepFilterNode } from '../lib/audio/deepFilterNet'
import { createOwnVoiceGate, spectralBrightness, type OwnVoiceGate } from '../lib/audio/ownVoiceGate'
import { createClickSuppressorNode, installInputNoiseHints } from '../lib/audio/clickSuppressor'
import {
  createSmartNetNode,
  smartNetOptionsForAudioProcessing,
  type SmartNetNode,
} from '../lib/audio/smartnet'
import { createVoiceLeveler, type VoiceLeveler } from '../lib/audio/voiceLeveler'
import { createComfortNoise, type ComfortNoise } from '../lib/audio/comfortNoise'
import { useAndroidUpdate } from '../components/AndroidUpdatePrompt'
import MicAbTest from '../components/MicAbTest'
import {
  formatKeyLabel,
  micModeOptions,
  micToggles,
  noiseSuppressionHint,
  NOISE_MODES,
  type MicToggleKey,
} from '../lib/audio/micControls'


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

// Готовые статусы. Значение — то, что увидят другие (с эмодзи, как было), подпись —
// короткая, под плитку на телефоне; на десктопе плиток нет и показывается значение.
const STATUS_PRESETS = [
  { value: '🎮 Играю', label: 'Играю', icon: 'play' },
  { value: '🎧 Слушаю музыку', label: 'Музыка', icon: 'headphones' },
  { value: '💻 Работаю', label: 'Работаю', icon: 'monitor' },
  { value: '😴 Отдыхаю', label: 'Отдыхаю', icon: 'sun' },
]

export type SettingsTab = 'profile' | 'voice' | 'notifications' | 'language' | 'privacy' | 'updates' | 'about' | 'account'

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

// Настройки аккаунта, разбитые на вкладки (навигация слева, как в Discord):
// профиль, голос и звук, уведомления, приватность, аккаунт.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»);
// initialTab — чтобы гостевой баннер открывал сразу вкладку «Аккаунт».
// Тон — точным числом, шум — округлённо и с «≈»: у щелчка нет частоты, у него
// есть центр энергии, и точность до герца тут была бы враньём.

export default function SettingsModal({ onClose, initialTab }: { onClose: () => void; initialTab?: SettingsTab }) {
  const { user, token, onUserUpdate, onLogout, onTokenUpdate } = useAppCtx()
  const { statusOf, setStatus } = useAppData()
  const voice = useVoiceCtx()
  const androidUpdate = useAndroidUpdate()
  const desktopUpdate = useDesktopUpdate()
  const nav = useNavigate()
  // Должно совпадать с TarnMedia: браузеры на телефонах и планшетах используют
  // прямую дорожку микрофона, хотя Capacitor там сообщает platform = web.
  const androidAudioPath = isMobileAudioPath()
  const voiceCallActive = !!voice.voiceChannelId || voice.callStatus !== null || voice.incomingCall !== null

  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'profile')
  const { language } = useLanguage()
  const translation = useTranslationSettings()

  const [nick, setNick] = useState(user.displayName || '')
  const [bio, setBio] = useState(user.bio || '')
  const [profileBusy, setProfileBusy] = useState(false)
  const [statusDraft, setStatusDraft] = useState(() => statusOf(user.id) || '')
  const [msg, setMsg] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null)
  const avatarInput = useRef<HTMLInputElement>(null)

  // Ключ секретных чатов на этом устройстве: без него перевыпуск кода восстановления
  // недоступен — бэкап пересобирается из SMK, которого локально нет.
  const [secretKeysHere, setSecretKeysHere] = useState<boolean | null>(null)
  const [rotatingSecret, setRotatingSecret] = useState(false)
  const [secretCodeError, setSecretCodeError] = useState('')
  const [rotatedSecretCode, setRotatedSecretCode] = useState('')
  const [secretCodeCopied, setSecretCodeCopied] = useState(false)

  useEffect(() => {
    if (tab !== 'privacy') return
    let cancelled = false
    void hasSecretKeysLocally()
      .then((has) => !cancelled && setSecretKeysHere(has))
      .catch(() => !cancelled && setSecretKeysHere(false))
    return () => {
      cancelled = true
    }
  }, [tab])

  async function rotateSecretCode() {
    if (rotatingSecret) return
    if (!(await confirmDialog({ title: 'Перевыпустить код восстановления?', message: 'Старый код перестанет работать. Новый код показываем один раз — сохраните его.', confirmLabel: 'Перевыпустить' }))) return
    setRotatingSecret(true)
    setSecretCodeError('')
    try {
      setRotatedSecretCode(await rotateSecretRecoveryCode())
      setSecretCodeCopied(false)
    } catch (error) {
      setSecretCodeError(error instanceof Error ? error.message : 'Не удалось перевыпустить код')
    } finally {
      setRotatingSecret(false)
    }
  }

  function downloadSecretCode() {
    const blob = new Blob([secretRecoveryCodeFileContents(rotatedSecretCode, user.username)], {
      type: 'text/plain;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-secret-recovery-${user.username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [spks, setSpks] = useState<MediaDeviceInfo[]>([])

  // Тонкая настройка микрофона + живой тест уровня
  const [micTestOn, setMicTestOn] = useState(false)
  // Оба состояния питают ТЕКСТ под режимом («работает» / «не удалось включить»),
  // а не отладочную панель: та вместе с A/B «сырой ↔ обработанный» была оснасткой
  // для сравнения нашей модели с прежним «Умным» и убрана вместе с ним.
  const [micTestNoiseSuppressor, setMicTestNoiseSuppressor] = useState<boolean | null>(null)
  const [micTestClickSuppressor, setMicTestClickSuppressor] = useState<boolean | null>(null)
  const [loginRevealed, setLoginRevealed] = useState(false)
  const [loginCopied, setLoginCopied] = useState(false)
  const [capturingPtt, setCapturingPtt] = useState(false)
  const meterRef = useRef<HTMLDivElement>(null)
  const gainNodeRef = useRef<GainNode | null>(null)
  const sinkNodeRef = useRef<GainNode | null>(null)
  const micTestReleaseRef = useRef<Promise<void>>(Promise.resolve())
  const voiceRef = useRef(voice)
  useEffect(() => {
    voiceRef.current = voice
  }, [voice])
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
  const [recoveryPasswordOpen, setRecoveryPasswordOpen] = useState(false)
  const [recoveryPassword, setRecoveryPassword] = useState('')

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
    setRecoveryPassword('')
    setRecoveryPasswordOpen(false)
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
    // Reuse permission from the call instead of opening a second microphone.
    // Different capture processing can interfere with the call's echo canceller.
    if (voiceCallActive) return
    let alive = true
    const previousRelease = micTestReleaseRef.current
    const probe = (async () => {
      try {
        await previousRelease
        if (!alive) return
        await navigator.mediaDevices
          ?.getUserMedia({ audio: {
            echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          } })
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
    // The permission probe also owns the device until its late stream is stopped.
    micTestReleaseRef.current = probe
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


  // «Профиль» сохраняется одной кнопкой внизу — на любой ширине. Шлём только то, что
  // реально изменилось: иначе одно нажатие всегда уходило бы двумя запросами и
  // перезаписывало статус, которого никто не трогал. Прежние saveNick/saveStatus
  // обслуживали кнопки у каждого поля в широкой раскладке и ушли вместе с ней.
  const nickChanged = nick.trim() !== (user.displayName || '')
  const bioChanged = bio.trim() !== (user.bio || '')
  const statusChanged = statusDraft.trim() !== (statusOf(user.id) || '')
  const profileDirty = nickChanged || bioChanged || statusChanged

  async function saveProfile() {
    if (!profileDirty || profileBusy) return
    setProfileBusy(true)
    setMsg('')
    try {
      if (nickChanged) {
        const d = await api.changeDisplayName(nick.trim(), token)
        onUserUpdate(d.user)
      }
      if (bioChanged) {
        const d = await api.changeBio(bio.trim(), token)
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


  function pickAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setAvatarCropFile(file)
  }
  async function uploadAvatar(file: File) {
    setAvatarCropFile(null)
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setMsg(imageTooLargeMessage)
      return
    }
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
  const [lowLatencyVoice, setLowLatencyVoice] = useState(() => readVoicePacketDuration() === 10)
  const [voiceLatencyError, setVoiceLatencyError] = useState(false)
  // Только тумблеры: шумоподавление — не флаг, а режим, у него свой селектор.
  function toggleProc(key: MicToggleKey) {
    voice.setAudioProcessing({ ...ap, [key]: !ap[key] })
  }

  // Честно говорим, что вышло на самом деле: выбранный режим — ещё не значит, что
  // нейросеть поднялась именно на этом устройстве. Это не описание режима (кнопки
  // «Выкл / Обычное / Умное / Сильное» говорят сами за себя), а состояние, которого
  // не видно больше НИГДЕ: не поднявшись, нейрошумодав молча уступает браузерному.
  //
  // Замер берём оттуда, где звук идёт прямо сейчас: в звонке — из звонка, иначе — из
  // проверки микрофона. Сами подписи и набор тумблеров считает lib/audio/micControls —
  // общий с экраном звонка, чтобы настройки там и здесь не расходились.
  const filterStatus = <T,>(live: T, test: T): T | null => (voiceCallActive ? live : micTestOn ? test : null)
  const denoiserStatus = filterStatus(voice.noiseSuppressor, micTestNoiseSuppressor)
  const noiseHint = noiseSuppressionHint(ap.noiseSuppression, denoiserStatus, androidAudioPath)
  const toggles = micToggles(ap, {
    androidAudioPath,
    clickStatus: filterStatus(voice.clickSuppressor, micTestClickSuppressor),
    denoiserStatus,
  })

  // Живой тест микрофона: свой поток + анализатор, отражает выбранное устройство,
  // обработку и усиление. Уровень пишем прямо в ширину полоски (без ре-рендеров).
  useEffect(() => {
    if (tab !== 'voice' || !micTestOn || voiceCallActive) {
      if (voiceCallActive) setMicTestOn(false)
      setMicTestNoiseSuppressor(null)
      setMicTestClickSuppressor(null)
      return
    }
    const meterElement = meterRef.current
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
    let sourceForCleanup: MediaStreamAudioSourceNode | null = null
    let gainForCleanup: GainNode | null = null
    let sinkForCleanup: GainNode | null = null
    let contextClosed: Promise<void> | null = null
    const previousRelease = micTestReleaseRef.current
    const releaseResources = () => {
      cancelAnimationFrame(raf)
      // Silence monitoring immediately, including modes without a worklet.
      if (sinkForCleanup) { sinkForCleanup.gain.value = 0; sinkForCleanup.disconnect() }
      sourceForCleanup?.disconnect()
      if (gainNodeRef.current === gainForCleanup) gainNodeRef.current = null
      if (sinkNodeRef.current === sinkForCleanup) sinkNodeRef.current = null
      denoiser?.disconnect()
      smartnet?.dispose()
      clickSuppressor?.disconnect()
      disposeInputNoiseHints?.()
      voiceLeveler?.disconnect()
      comfortNoise?.stop()
      ownVoiceGate?.disconnect()
      stream?.getTracks().forEach((t) => t.stop())
      denoiser = smartnet = clickSuppressor = null
      disposeInputNoiseHints = voiceLeveler = comfortNoise = ownVoiceGate = null
      sourceForCleanup = gainForCleanup = sinkForCleanup = stream = null
      if (ctx && !contextClosed) contextClosed = ctx.close().catch(() => {})
      return contextClosed ?? Promise.resolve()
    }
    setMicTestNoiseSuppressor(null)
    setMicTestClickSuppressor(null)
    const started = (async () => {
      try {
        // Closing an AudioContext is asynchronous. A mode change must finish
        // releasing the previous graph and any pending capture before reopening
        // the device with different browser NS/AGC constraints.
        await previousRelease
        if (!alive) return
        ctx = new AudioContext({ sampleRate: 48000 })
        await ctx.resume()
        if (!alive) return
        if (!androidAudioPath && isNeuralMode(ap.noiseSuppression)) {
          if (ap.noiseSuppression === 'deep') {
            denoiser = await createDeepFilterNode(ctx)
          } else {
            smartnet = await createSmartNetNode(ctx, smartNetOptionsForAudioProcessing({
              noiseSuppression: ap.noiseSuppression,
            }))
            denoiser = smartnet?.node ?? null
            // Причину сбоя больше не показываем отдельной строкой: текст под режимом
            // и так честно говорит «не удалось включить — работает обычное».
            smartnet?.onFailure(() => { if (alive) setMicTestNoiseSuppressor(false) })
          }
          if (!alive) {
            void releaseResources()
            return
          }
          setMicTestNoiseSuppressor(!!denoiser)
        } else {
          setMicTestNoiseSuppressor(null)
        }
        if (!androidAudioPath && effectiveClickSuppression(
          ap.noiseSuppression,
          ap.clickSuppression,
          !!denoiser,
        )) {
          clickSuppressor = await createClickSuppressorNode(
            ctx,
            clickSuppressionProfile(ap.noiseSuppression),
          )
          if (!alive) {
            void releaseResources()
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
        if (!alive) { void releaseResources(); return }
        const src = ctx.createMediaStreamSource(stream)
        sourceForCleanup = src
        const gain = ctx.createGain()
        gainForCleanup = gain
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
        // Сквозной узел на СЫРОМ микрофоне, до фильтров: с него начинается цепочка
        // теста. Отдельный от analyser выше, потому что у того fftSize завязан на
        // spectralBrightness для гейта своего голоса и трогать его нельзя.
        const inputTap = ctx.createAnalyser()
        // Нейросеть сглаживает фронт клика, поэтому в «Умном» и «Сильном» transient-фильтр
        // стоит ДО модели. Браузерный и выключенный режимы держат прежний порядок — после.
        // Сквозной узел первым звеном: узел, не ведущий к destination, движок
        // вправе не прокачивать, и буфер остался бы нулевым.
        src.connect(inputTap)
        let head: AudioNode = inputTap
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
        if (clickSuppressor) disposeInputNoiseHints = installInputNoiseHints(clickSuppressor)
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
          !!denoiser,
        ) && !androidAudioPath ? createOwnVoiceGate(ctx) : null
        // Прослушивание своего голоса — часть проверки: без слышимого результата
        // остаётся одна полоска уровня, по которой о звуке судить нельзя.
        const sink = ctx.createGain()
        sinkForCleanup = sink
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
        const tick = () => {
          if (!alive) return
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
          raf = requestAnimationFrame(tick)
        }
        tick()
      } catch {
        void releaseResources()
        if (alive) setMicTestOn(false)
        /* нет доступа к микрофону — тест недоступен */
      }
    })()
    return () => {
      alive = false
      const closed = releaseResources()
      // A pending getUserMedia/model initialization can resolve after cleanup.
      // Drain it and release its late resources before the next selection starts.
      micTestReleaseRef.current = Promise.all([started, closed])
        .then(() => releaseResources())
      if (meterElement) meterElement.style.width = '0%'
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

  async function makeRecoveryCode(e: FormEvent) {
    e.preventDefault()
    if (recoveryBusy) return
    const password = recoveryPassword
    if (!password) {
      setRecoveryMsg('Введите текущий пароль')
      return
    }
    // Пароль нужен только этому запросу. Убираем его из React-состояния до
    // сетевого вызова и не возвращаем в поле после ошибки.
    setRecoveryPassword('')
    setRecoveryPasswordOpen(false)
    setRecoveryBusy(true)
    setRecoveryMsg('')
    setRecoveryCopied(false)
    try {
      const code = await createRecoveryCode(password)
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
    void countRetiredOnServer()
      .then((n) => { if (!cancelled) setRetiredCount(n) })
      .catch(() => {})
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
    if (pwNew.length < 10) {
      setPwMsg('Новый пароль — минимум 10 символов')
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
    if (claimPw.length < 10) {
      setClaimMsg('Пароль — минимум 10 символов')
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
          {tab !== 'profile' && (
            <header className="settings-head">
              <h3>{activeMeta.label}</h3>
              <p>{activeMeta.sub}</p>
            </header>
          )}

          {/* «Профиль» — одна раскладка на все ширины: шапка с аватаром, разделы
              карточками и ОДНА кнопка сохранения внизу. Раньше их было две, и
              широкая осталась в прежнем плоском виде с отдельной кнопкой
              «Сохранить» у каждого поля - две разметки одного экрана расходились
              при каждой правке. Стили .prof-m никогда не были привязаны к ширине. */}
          {tab === 'profile' && (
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
                      <Icon name="trash" size={15} />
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
                <div className="prof-m-cell prof-m-cell-stack">
                  <label className="prof-m-cell-label" htmlFor="prof-m-bio">
                    О себе
                  </label>
                  <textarea
                    id="prof-m-bio"
                    className="prof-m-cell-area"
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Пара строк о себе — их видно в карточке профиля"
                    maxLength={300}
                    rows={3}
                  />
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

          {tab === 'voice' && (
            <div className="settings-panel">
              <label className="settings-label">Микрофон</label>
              <select className="settings-select" aria-label="Микрофон" value={voice.micId} onChange={(e) => voice.setMicId(e.target.value)}>
                <option value="">По умолчанию</option>
                {mics.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Микрофон ' + d.deviceId.slice(0, 6)}
                  </option>
                ))}
              </select>

              <label className="settings-label">Динамик</label>
              <select className="settings-select" aria-label="Динамик" value={voice.spkId} onChange={(e) => voice.setSpkId(e.target.value)}>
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
              {noiseHint && <div className="settings-hint">{noiseHint}</div>}

              <label className="settings-label">Обработка микрофона</label>
              <div className="settings-toggles">
                {toggles.map((toggle) => (
                  <label className="toggle-row" key={toggle.key}>
                    <span className="toggle-text">
                      <span className="toggle-title">{toggle.title}</span>
                      <span className="toggle-sub">{toggle.sub}</span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={toggle.checked}
                      disabled={toggle.disabled}
                      onChange={() => toggleProc(toggle.key)}
                    />
                  </label>
                ))}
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

              {!androidAudioPath && (
                <div className="settings-toggles">
                  <label className="toggle-row">
                    <span className="toggle-text">
                      <span className="toggle-title">Сниженная задержка передачи</span>
                      <span className="toggle-sub">Для стабильного соединения. При обрывах звука выключите. Применится при следующем подключении.</span>
                    </span>
                    <input
                      type="checkbox"
                      className="toggle-switch"
                      checked={lowLatencyVoice}
                      onChange={() => {
                        const saved = saveVoicePacketDuration(lowLatencyVoice ? 20 : 10)
                        setVoiceLatencyError(!saved)
                        if (saved) setLowLatencyVoice(!lowLatencyVoice)
                      }}
                    />
                  </label>
                  {voiceLatencyError && <div className="settings-hint" role="alert">Не удалось сохранить настройку задержки.</div>}
                </div>
              )}

              <label className="settings-label">Режим микрофона</label>
              <div className="settings-seg">
                {micModeOptions(androidAudioPath).map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    className={cx('settings-seg-btn', tuning.inputMode === mode.value && 'active')}
                    onClick={() => voice.setVoiceTuning({ ...tuning, inputMode: mode.value })}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>

              {androidAudioPath && (
                <div className="settings-hint">
                  На телефоне или планшете используется прямой микрофон с системным эхоподавлением. Передача по кнопке, VAD и программное усиление здесь отключены, чтобы не потерять звук в звонке.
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
                  disabled={voiceCallActive}
                >
                  {micTestOn ? 'Остановить' : 'Проверить'}
                </button>
                <div className="mic-meter" aria-hidden>
                  <div className="mic-meter-fill" ref={meterRef} />
                  {tuning.inputMode === 'voice' && tuning.vadThreshold > 0 && (
                    <div className="mic-meter-threshold" style={{ left: `${Math.min(100, tuning.vadThreshold * 0.75)}%` }} />
                  )}
                </div>
              </div>
              <div className="settings-hint">
                Скажите что-нибудь — услышите себя со всеми включёнными фильтрами и увидите уровень.
                {tuning.inputMode === 'voice' && tuning.vadThreshold > 0 ? ' Метка — порог активации.' : ''}
                {micTestOn ? ' 🎧 Используйте наушники, чтобы избежать эха.' : ''}
                {micTestOn && !androidAudioPath
                  ? ' На время проверки эхоподавление выключено: иначе оно принимает ваш же монитор за эхо и режет голос обрывками. В звонке оно работает как настроено.'
                  : ''}
                {' '}Тонкая настройка работает на новом голосовом движке (TarnMedia).
                {voiceCallActive ? ' Во время активного звонка тест отключён, чтобы не захватывать микрофон второй раз.' : ''}
              </div>
              {IS_DESKTOP && !androidAudioPath && hasIntegratedNoiseFeatures(ap.noiseSuppression) && (
                <MicAbTest
                  deviceId={voice.micId}
                  disabled={voiceCallActive || micTestOn}
                  disabledReason={voiceCallActive
                    ? 'Закончите звонок перед A/B: второй захват микрофона может нарушить разговор.'
                    : micTestOn
                      ? 'Сначала остановите обычный тест микрофона — A/B должен один владеть входом.'
                      : ''}
                />
              )}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="settings-panel">
              <label className="settings-label">Push-уведомления</label>
              <div className="settings-toggles settings-toggles-flat">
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

              <label className="settings-label">Секретные чаты</label>
              {secretKeysHere === null && (
                <div className="settings-hint">Проверяем ключ на этом устройстве…</div>
              )}
              {secretKeysHere === false && (
                <div className="settings-hint">
                  Ключа секретных чатов на этом устройстве нет. Откройте его кодом восстановления в
                  секретном чате — после этого код можно будет перевыпустить здесь.
                </div>
              )}
              {secretKeysHere && !rotatedSecretCode && (
                <>
                  <div className="settings-hint">
                    Ключ восстановления секретных чатов открывает резервную копию их ключей. Если старый
                    ключ мог попасть к другим, перевыпустите его: прежний перестанет работать, а ключ и
                    переписка останутся прежними.
                  </div>
                  <button
                    type="button"
                    className="ghost-btn small"
                    disabled={rotatingSecret}
                    onClick={() => void rotateSecretCode()}
                  >
                    {rotatingSecret ? 'Перевыпускаем…' : 'Перевыпустить ключ восстановления'}
                  </button>
                </>
              )}
              {secretCodeError && <div className="ms-secret-error">{secretCodeError}</div>}
              {rotatedSecretCode && (
                <>
                  <div className="settings-hint">
                    Новый ключ показан один раз и уже заменил прежний. Сохраните его — на сервере ключа нет.
                  </div>
                  <code className="auth-recovery-code">{rotatedSecretCode}</code>
                  <div className="auth-recovery-actions">
                    <button type="button" className="primary" onClick={downloadSecretCode}>
                      Сохранить файл
                    </button>
                    <button
                      type="button"
                      className="auth-guest-btn"
                      onClick={async () => {
                        await copyText(rotatedSecretCode)
                        setSecretCodeCopied(true)
                      }}
                    >
                      {secretCodeCopied ? 'Скопировано' : 'Скопировать код'}
                    </button>
                  </div>
                </>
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
                      placeholder="Пароль (мин. 10 символов)"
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
                  <label className="settings-label">Код восстановления аккаунта</label>
                  <div className="settings-hint">
                    Открывает доступ и вашу личную переписку, если пароль забыт и вы заходите с нового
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
                    <>
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => {
                          setRecoveryPasswordOpen(true)
                          setRecoveryMsg('')
                        }}
                        disabled={recoveryBusy}
                      >
                        {hasRecoveryCode
                          ? 'Создать новый код аккаунта (прежний перестанет работать)'
                          : 'Создать код восстановления аккаунта'}
                      </button>
                      {recoveryPasswordOpen && (
                        <form className="set-pw-form" onSubmit={makeRecoveryCode}>
                          <input
                            type="password"
                            className="set-input"
                            aria-label="Текущий пароль"
                            placeholder="Текущий пароль"
                            value={recoveryPassword}
                            onChange={(e) => setRecoveryPassword(e.target.value)}
                            autoComplete="current-password"
                            autoFocus
                          />
                          <button type="submit" className="primary small" disabled={recoveryBusy || !recoveryPassword}>
                            {recoveryBusy ? 'Создаём…' : 'Подтвердить и создать'}
                          </button>
                        </form>
                      )}
                    </>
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
                      placeholder="Новый пароль (мин. 10 символов)"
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
              <div className="settings-actions">
                <button
                  type="button"
                  className="ghost-btn settings-action-btn"
                  onClick={() => {
                    onClose()
                    void nav('/qr')
                  }}
                >
                  Подключить устройство по QR-коду
                </button>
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
                      void nav('/admin')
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
