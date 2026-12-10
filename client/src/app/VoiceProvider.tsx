import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  useVoice,
  DEFAULT_VOICE_TUNING,
  type AudioProcessing,
  type NoiseSuppressionMode,
  type CallParticipant,
  type CallVideo,
  type VoiceConnectionQuality,
  type VoiceTuning,
  type MicrophoneIssue,
} from '../hooks/useVoice'
import { hasActiveVoiceSession, mobileAudioProcessing } from '../lib/audio/audioTuning'
import { useSpatial, type SpatialApi } from '../hooks/useSpatial'
import { playCallEnd, startRingtone, stopRingtone } from '../lib/sounds'
import { setNativeCallAudioActive } from '../lib/audio/nativeCallAudio'
import { appIsInFocus, hideDesktopToast, showDesktopToast } from '../lib/platform/desktopNotifications'
import { isMobileAudioPath } from '../lib/platform/mobileAudio'
import { useAppCtx } from './AppContext'
import { useAppData, type PersonUser } from './AppData'
import ScreenShareSettingsModal from '../components/ui/ScreenShareSettingsModal'
import { confirmDialog } from '../components/ui/Dialogs'
import { readScreenShareSettings, SCREEN_SHARE_STORAGE_KEY } from '../lib/screenShare'

// Глобальное голосовое состояние новой оболочки: голосовые каналы (V1) + звонки друзьям (V2).
// Держит хук useVoice (TarnMedia) и сокет-сигналинг звонков. Живёт в AppShell — голос/звонок
// не прерываются при переходах между страницами.

interface IncomingCall {
  from: PersonUser
  room: string
  // Проставлен, если зовут в групповой чат: экран звонка покажет группу, а не звонящего.
  groupId?: string
}
type CallStatus = 'outgoing' | 'active' | 'waiting' | null
export interface AvailableCall {
  room: string
  groupId?: string
  peerId?: string
  participants: number
}
type MediaJoinAck = { ok: true } | { ok: false; error: string }
// Сколько максимум может висеть входящий звонок. Сервер снимает приглашение через 45 с
// (PENDING_CALL_TTL в socket/calls.ts) — запас поверх него, чтобы не обгонять честный call_canceled.
const INCOMING_CALL_TTL_MS = 50_000
// Состояние звонка, которым сервер отвечает на call_sync (см. socket/calls.ts).
// from/groupId необязательны: со старым сервером входящий можно только погасить.
type CallSyncState = {
  incoming?: { room?: string; fromUserId?: string; from?: PersonUser | null; groupId?: string } | null
}

interface VoiceCtxValue {
  // голос-каналы
  voiceChannelId: string | null
  voiceLabel: string
  joinChannel: (channelId: string, label: string) => void
  joinSpatial: (roomId: string, label: string) => void
  spatial: SpatialApi
  leave: () => void
  // аудио-контролы
  muted: boolean
  toggleMute: () => void
  deafened: boolean
  toggleDeafen: () => void
  micError: boolean
  micIssue: MicrophoneIssue
  retryMicrophone: () => Promise<boolean>
  // Ошибка устройства (камера, экран, переключение микрофона) для общего баннера.
  deviceError: string | null
  clearDeviceError: () => void
  // Обнаружена акустическая заводка, входящий звук временно приглушён.
  feedbackGuard: boolean
  // Нейросетевой шумодав: null — режим не выбран, true — работает, false — выбран, но
  // среда не потянула (тогда микрофон захвачен с браузерным шумодавом).
  noiseSuppressor: boolean | null
  // Отдельный transient-фильтр щелчков: null — выключен, true — AudioWorklet работает,
  // false — тумблер включён, но узел на этом устройстве не поднялся.
  clickSuppressor: boolean | null
  participants: CallParticipant[]
  // видео / демонстрация экрана / качество
  cameraOn: boolean
  toggleCamera: () => void
  screenOn: boolean
  toggleScreen: () => void
  videos: CallVideo[]
  isConnected: boolean
  // громкость по собеседнику + локальный мьют («заглушить для меня»)
  volumes: Record<string, number>
  setUserVolume: (username: string, volume: number) => void
  mutedUsers: Set<string>
  setUserMuted: (username: string, muted: boolean) => void
  // выбор устройств (живое переключение)
  micId: string
  spkId: string
  camId: string
  setMicId: (id: string) => void
  setSpkId: (id: string) => void
  setCamId: (id: string) => void
  // обработка микрофона (шумо-/эхоподавление, автоусиление) — применяется сразу; при активном звонке микрофон кратко перезапускается
  audioProcessing: AudioProcessing
  setAudioProcessing: (p: AudioProcessing) => void
  // тонкая настройка микрофона: активация голосом/рация, порог, усиление входа (TarnMedia)
  voiceTuning: VoiceTuning
  setVoiceTuning: (t: VoiceTuning) => void
  // звонки
  callPeer: PersonUser | null
  // id группового чата, если звонок групповой (иначе null). Имя/аватар берутся из AppData.
  callGroupId: string | null
  callStatus: CallStatus
  incomingCall: IncomingCall | null
  // Автоплей рингтона заблокирован браузером до первого жеста: UI предлагает кнопку.
  ringtoneBlocked: boolean
  retryRingtone: () => void
  callNote: string
  // Момент начала активного разговора (мс). Длительность считает сам UI через
  // useCallDuration: секундный тик не должен перерисовывать всё дерево голоса.
  callStartedAt: number | null
  callExpanded: boolean
  // Чат внутри звонка. Живёт здесь, а не в CallScreen: открыть его просят и снаружи —
  // плашка сообщения от собеседника ведёт именно сюда, а не в обычную переписку.
  callChatOpen: boolean
  setCallChatOpen: (v: boolean) => void
  setCallExpanded: (v: boolean) => void
  startCall: (peer: PersonUser) => void
  startGroupCall: (group: { id: string; name: string; avatarUrl?: string | null }) => void
  acceptCall: () => void
  declineCall: () => void
  hangUp: () => void
  inviteToCall: (friend: PersonUser) => void
  availableCalls: AvailableCall[]
  joiningCallRoom: string | null
  joinCall: (room: string) => void
}

const Ctx = createContext<VoiceCtxValue | null>(null)

export function useVoiceCtx(): VoiceCtxValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useVoiceCtx использован вне <VoiceProvider>')
  return v
}

// Высокочастотная часть голосового состояния: «кто говорит», пинг и качество.
// Живёт отдельно, потому что иначе каждое слово в звонке перерисовывало и открытую
// переписку, и список диалогов — им эти данные не нужны.
export interface VoiceLiveValue {
  speaking: Set<string>
  ping: number | null
  quality: VoiceConnectionQuality | null
}

const LiveCtx = createContext<VoiceLiveValue | null>(null)

export function useVoiceLive(): VoiceLiveValue {
  const v = useContext(LiveCtx)
  if (!v) throw new Error('useVoiceLive использован вне <VoiceProvider>')
  return v
}

const DEFAULT_AUDIO_PROCESSING: AudioProcessing = {
  echoCancellation: true,
  // Нейросетевой по умолчанию: шумодав, включённый вручную в настройках, для большинства
  // не существует — а разница слышна каждому собеседнику. Не 'deep': тот тянет 24 МБ
  // ассетов и заметно тяжелее, его выбирают осознанно.
  // Если среда не потянет (нет AudioWorklet, не та частота, ассеты не загрузились),
  // createSmartNetNode вернёт null и транспорт сам откатится на браузерный.
  noiseSuppression: 'smartnet',
  autoGainControl: true,
  // Гейт «только мой голос» — по умолчанию выключен, в отличие от шумодава. Шумодав
  // ошибается в сторону «шум остался», а гейт — в сторону «твоя тихая фраза стала
  // тише», и такую цену нельзя назначать молча: пусть включает тот, кому мешают
  // разговоры вокруг.
  ownVoiceOnly: false,
  // Подавитель щелчков — включён. Раньше был выключен «пусть выбирает пользователь», но
  // это оказалось решением в пользу тишины: тумблер, о котором никто не знает, для
  // большинства не существует, а щелчки слышит собеседник, а не ты сам. Плюс до недавнего
  // времени их невольно маскировал лимитер, стоявший в цепочке всегда; его убрали (он
  // проваливал голос на 120 мс от каждого удара по клавише) — и щелчки полезли наружу
  // во всех режимах, включая «Сильное».
  // Цена ошибки детектора невелика и обратима: он трогает только верх спектра, тело
  // голоса не задето, а выключить его можно одним тумблером.
  clickSuppression: true,
}

// Прежний дефолт. Тем, кто его никогда не менял, поднимаем режим до нейросетевого
// один раз: в хранилище лежит ровно то же значение, что ставилось молча по умолчанию,
// и отличить его от осознанного выбора нельзя. Флаг не даёт вернуть «умное» тому,
// кто после миграции сам предпочёл браузерный.
const PREVIOUS_DEFAULT_NS: NoiseSuppressionMode = 'browser'
const NS_DEFAULT_MIGRATION_KEY = 'audioProcessing.neuralDefault'

// Мобильные WebView и браузеры не пропускают микрофон через Web Audio, чтобы
// сохранить системное эхоподавление и стабильный разговорный аудиотракт.
// UI и транспорт используют один предикат из mobileAudio, поэтому настройки не
// обещают режимы, которые реальный аудиотракт не сможет включить.
function normalizeAudioProcessing(processing: AudioProcessing): AudioProcessing {
  if (!isMobileAudioPath()) return processing
  const normalized = mobileAudioProcessing()
  return (
    processing.echoCancellation === normalized.echoCancellation
    && processing.noiseSuppression === normalized.noiseSuppression
    && processing.autoGainControl === normalized.autoGainControl
    && processing.ownVoiceOnly === normalized.ownVoiceOnly
    && processing.clickSuppression === normalized.clickSuppression
  ) ? processing : normalized
}

// До версии с единым режимом настройка хранилась двумя флагами: noiseSuppression
// (браузерный) и rnnoise (нейросетевой) — их можно было включить одновременно.
// Разворачиваем старую пару в один режим, отдавая приоритет нейросетевому.
function migrateNoiseSuppression(stored: unknown, rnnoise: unknown): NoiseSuppressionMode {
  if (stored === 'off' || stored === 'browser' || stored === 'smartnet' || stored === 'deep') {
    return stored
  }
  // Все прежние имена «умного» ведут в 'smartnet' — единственный оставшийся умный режим.
  // 'neural' — каскад RNNoise + GTCRN, проигравший сравнение и убранный; 'gtcrn' — его
  // же однодневное имя (2026-07-30…31); rnnoise: true — ещё более ранняя пара флагов.
  // Ни одному из них уже нечего включать, а молчаливый откат на браузерный означал бы
  // для человека, выбравшего «умное», тихую потерю того, что он выбрал.
  if (stored === 'neural' || stored === 'gtcrn' || rnnoise === true) return 'smartnet'
  if (stored === false) return 'off'
  // Ничего сохранённого (или мусор) — это новый пользователь, ему полагается
  // текущий дефолт. Раньше здесь стояло 'browser', и зашитый тут прежний дефолт
  // пересиливал DEFAULT_AUDIO_PROCESSING: новичкам доставался браузерный режим.
  return DEFAULT_AUDIO_PROCESSING.noiseSuppression
}

function readAudioProcessing(): AudioProcessing {
  let processing: AudioProcessing
  try {
    const raw = localStorage.getItem('audioProcessing')
    const s = JSON.parse(raw || '{}')
    // Retired smartnetPreview preferences no longer select a different profile.
    // Both microphone paths use the accepted profile whenever the mode is Smart.
    processing = {
      echoCancellation: s.echoCancellation ?? true,
      noiseSuppression: migrateNoiseSuppression(s.noiseSuppression, s.rnnoise),
      autoGainControl: s.autoGainControl ?? true,
      ownVoiceOnly: s.ownVoiceOnly === true,
      // Не `=== true`: тогда зашитое здесь значение пересиливало бы дефолт, и всем, у
      // кого уже лежит сохранённый объект (а он есть у каждого, кто хоть раз трогал
      // настройки звука), подавитель достался бы выключенным. На этом уже обжигались
      // с режимом шумодава — см. migrateNoiseSuppression ниже. Явное false в хранилище
      // означает осознанный выбор и переживает обновление.
      clickSuppression: s.clickSuppression ?? DEFAULT_AUDIO_PROCESSING.clickSuppression,
    }
    // Разовый перевод на новый дефолт (см. PREVIOUS_DEFAULT_NS выше).
    if (raw && processing.noiseSuppression === PREVIOUS_DEFAULT_NS) {
      if (!localStorage.getItem(NS_DEFAULT_MIGRATION_KEY)) {
        localStorage.setItem(NS_DEFAULT_MIGRATION_KEY, '1')
        processing = { ...processing, noiseSuppression: DEFAULT_AUDIO_PROCESSING.noiseSuppression }
      }
    }
  } catch {
    return normalizeAudioProcessing({ ...DEFAULT_AUDIO_PROCESSING })
  }
  const normalized = normalizeAudioProcessing(processing)
  // Мобильные настройки нельзя оставлять расходящимися с прямым системным путём:
  // транспорт всё равно требует AEC/NS/AGC, а UI иначе покажет неработающий выбор.
  if (normalized !== processing) {
    try {
      localStorage.setItem('audioProcessing', JSON.stringify(normalized))
    } catch {
      /* приватный режим — оставим нормализованное состояние только в памяти */
    }
  }
  return normalized
}

// Разовый перевод порога активации с прежнего молчаливого дефолта 0 на новый:
// у тех, кто порог никогда не трогал, в хранилище лежит ровно то же значение,
// что ставилось по умолчанию, и отличить его от осознанного выбора нельзя.
// Флаг не даёт вернуть новый дефолт тому, кто после миграции сам предпочёл 0.
const VAD_DEFAULT_MIGRATION_KEY = 'voiceTuning.vadDefault12'

function readVoiceTuning(): VoiceTuning {
  try {
    const raw = localStorage.getItem('voiceTuning')
    const s = JSON.parse(raw || '{}')
    const tuning: VoiceTuning = {
      inputMode: s.inputMode === 'ptt' ? 'ptt' : 'voice',
      vadThreshold: typeof s.vadThreshold === 'number' ? Math.max(0, Math.min(100, s.vadThreshold)) : DEFAULT_VOICE_TUNING.vadThreshold,
      micGain: typeof s.micGain === 'number' ? Math.max(0, Math.min(200, s.micGain)) : DEFAULT_VOICE_TUNING.micGain,
      pttKey: typeof s.pttKey === 'string' && s.pttKey ? s.pttKey : DEFAULT_VOICE_TUNING.pttKey,
    }
    if (raw && s.vadThreshold === 0 && !localStorage.getItem(VAD_DEFAULT_MIGRATION_KEY)) {
      try {
        localStorage.setItem(VAD_DEFAULT_MIGRATION_KEY, '1')
        tuning.vadThreshold = DEFAULT_VOICE_TUNING.vadThreshold
        localStorage.setItem('voiceTuning', JSON.stringify(tuning))
      } catch {
        /* приватный режим — миграция повторится при следующем входе */
      }
    }
    return tuning
  } catch {
    return { ...DEFAULT_VOICE_TUNING }
  }
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const { token, user } = useAppCtx()
  const { socket, servers, nameOf } = useAppData()
  // Нативные alert/confirm блокируют окно (особенно Electron/Tauri) и не стилизованы.


  const [voiceChannelId, setVoiceChannelId] = useState<string | null>(null)
  const [voiceLabel, setVoiceLabel] = useState('')
  const [callPeer, setCallPeer] = useState<PersonUser | null>(null)
  const [callGroupId, setCallGroupId] = useState<string | null>(null)
  const [callStatus, setCallStatus] = useState<CallStatus>(null)
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null)
  const [ringtoneBlocked, setRingtoneBlocked] = useState(false)
  const [callNote, setCallNote] = useState('')
  // Снимаем синхронно: call_ended может прийти вслед за локальным отбоем до рендера.
  const callInProgress = useRef(false)
  const currentCallRoom = useRef<string | null>(null)
  const joinAttempt = useRef(0)
  // Растёт на каждый incoming_call: ответ call_sync, отправленного РАНЬШЕ звонка,
  // не должен гасить его, когда вернётся.
  const incomingGeneration = useRef(0)
  const [availableCalls, setAvailableCalls] = useState<AvailableCall[]>([])
  const [joiningCallRoom, setJoiningCallRoom] = useState<string | null>(null)
  const [callStartedAt, setCallStartedAt] = useState<number | null>(null)
  const [callExpanded, setCallExpanded] = useState(true)
  const [callChatOpen, setCallChatOpen] = useState(false)
  const [screenShareSettings, setScreenShareSettings] = useState(readScreenShareSettings)
  const [screenShareRequest, setScreenShareRequest] = useState<{ roomId: string } | null>(null)

  // Любая комната с живым микрофоном должна войти в Android voice-режим ДО
  // захвата AudioRecord. Иначе WebRTC получает дорожку без аппаратного AEC.
  useEffect(() => {
    void setNativeCallAudioActive(hasActiveVoiceSession(voiceChannelId, callStatus))
  }, [voiceChannelId, callStatus])
  useEffect(() => () => {
    void setNativeCallAudioActive(false)
  }, [])

  // Выбор устройств — состояние (живое переключение через useVoice), стартовое из localStorage
  const [micId, setMicIdState] = useState(() => localStorage.getItem('micId') || '')
  const [spkId, setSpkIdState] = useState(() => localStorage.getItem('spkId') || '')
  const [camId, setCamIdState] = useState(() => localStorage.getItem('camId') || '')
  const [audioProcessing, setAudioProcessingState] = useState<AudioProcessing>(readAudioProcessing)
  const setAudioProcessing = (p: AudioProcessing) => {
    const normalized = normalizeAudioProcessing(p)
    setAudioProcessingState(normalized)
    try {
      localStorage.setItem('audioProcessing', JSON.stringify(normalized))
    } catch {
      /* приватный режим — игнор */
    }
  }
  const [voiceTuning, setVoiceTuningState] = useState<VoiceTuning>(readVoiceTuning)
  const setVoiceTuning = (t: VoiceTuning) => {
    setVoiceTuningState(t)
    try {
      localStorage.setItem('voiceTuning', JSON.stringify(t))
    } catch {
      /* приватный режим — игнор */
    }
  }

  const persist = (key: string, set: (v: string) => void) => (id: string) => {
    set(id)
    try {
      localStorage.setItem(key, id)
    } catch {
      /* приватный режим — игнор */
    }
  }
  const setMicId = persist('micId', setMicIdState)
  const setSpkId = persist('spkId', setSpkIdState)
  const setCamId = persist('camId', setCamIdState)

  const endCallLocal = useCallback((feedback = true) => {
    joinAttempt.current += 1
    setJoiningCallRoom(null)
    const hadCall = callInProgress.current
    callInProgress.current = false
    currentCallRoom.current = null
    stopRingtone()
    if (hadCall && feedback) {
      playCallEnd()
      setCallNote('Звонок завершён')
    }
    setScreenShareRequest(null)
    setVoiceChannelId(null)
    setCallPeer(null)
    setCallGroupId(null)
    setCallStatus(null)
    setCallExpanded(true)
    setCallChatOpen(false)
    // Входящий сбрасываем здесь же: любое «звонка больше нет» (завершён, недоступен,
    // отклонён) обязано гасить и рингтон. Раньше его снимал только call_canceled, и
    // потерянное событие оставляло зацикленный рингтон звенеть до перезагрузки.
    setIncomingCall(null)
  }, [])

  const leave = useCallback(() => {
    setScreenShareRequest(null)
    socket?.emit('voice_leave')
    socket?.emit('spatial_leave')
    setVoiceChannelId(null)
    setVoiceLabel('')
  }, [socket])

  const hangUp = useCallback(() => {
    if (callGroupId) {
      // В групповом звонке нет одного «того самого» собеседника: и отмена дозвона, и
      // выход из разговора адресуются комнатой. call_end снимает нас из участников, а
      // сервер сам разошлёт остальным call_participant_left / call_ended.
      socket?.emit('call_end', { room: voiceChannelId })
    } else if (callPeer) {
      if (callStatus === 'outgoing') {
        socket?.emit('call_cancel', { toUserId: callPeer.id, room: voiceChannelId })
      } else {
        socket?.emit('call_end', { toUserId: callPeer.id, room: voiceChannelId })
      }
    }
    endCallLocal()
  }, [socket, callPeer, callGroupId, callStatus, voiceChannelId, endCallLocal])

  const onConnectError = useCallback((err: Error) => {
    if (voiceChannelId) {
      if (voiceChannelId.startsWith('dmcall:')) {
        hangUp()
      } else {
        leave()
      }
    }
    // Вместо нативного alert (блокирует UI в Electron/Tauri и выглядит как
    // системный сбой): причина остаётся в плашке звонка. Ставим после уборки —
    // endCallLocal мог подставить «Звонок завершён», а ошибка важнее.
    setCallNote(err.message)
  }, [voiceChannelId, hangUp, leave])

  // Вернуть участие в звонке после обрыва транспорта. Сервер снимает участие,
  // когда окно восстановления истекло, а звонок при этом остаётся жить: у
  // собеседника статус «ждём», разговор не завершён. Запрос call_resume
  // возвращает и членство, и доступ к медиа-комнате. Голосовым каналам и
  // пространственным комнатам это не нужно: там своё членство.
  const restoreCallMembership = useCallback(async (room: string) => {
    if (!socket || !room.startsWith('dmcall:')) return false
    if (!socket.connected) {
      const reconnected = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          socket.off('connect', onConnect)
          resolve(false)
        }, 10_000)
        const onConnect = () => {
          clearTimeout(timer)
          resolve(true)
        }
        socket.on('connect', onConnect)
      })
      if (!reconnected) return false
    }
    return new Promise<boolean>((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve(false)
      }, 5_000)
      socket.timeout(5_000).emit('call_resume', { room }, (error: Error | null, result?: { ok?: boolean }) => {
        clearTimeout(timer)
        if (settled) return
        settled = true
        resolve(!error && result?.ok === true)
      })
    })
  }, [socket])

  // Тот же возврат, но по событию подключения сокета. Смена сетевого интерфейса
  // рвёт транспорт на устройстве мгновенно, а сервер узнаёт об этом только по
  // своему ping-таймауту — через десятки секунд. Без этого запроса новый сокет
  // остался бы без членства, и поздний таймаут старого сокета выкинул бы из
  // звонка того, кто уже на связи.
  const resumeInFlightRef = useRef(false)
  const lastResumeAtRef = useRef(0)
  useEffect(() => {
    if (!socket || !voiceChannelId || !voiceChannelId.startsWith('dmcall:')) return
    // Один resume на восстановление. Раньше событие zoom reconnect могло прийти
    // несколько раз подряд (и параллельно с restoreCallMembership из useVoice):
    // сервер получал шторм одинаковых запросов и каждый раз будил звонок.
    const resume = () => {
      const now = Date.now()
      if (resumeInFlightRef.current || now - lastResumeAtRef.current < 2000) return
      resumeInFlightRef.current = true
      lastResumeAtRef.current = now
      socket.timeout(5_000).emit('call_resume', { room: voiceChannelId }, () => {
        resumeInFlightRef.current = false
      })
    }
    socket.on('connect', resume)
    return () => {
      resumeInFlightRef.current = false
      socket.off('connect', resume)
    }
  }, [socket, voiceChannelId])

  const v = useVoice(
    voiceChannelId,
    token,
    micId || undefined,
    spkId || undefined,
    audioProcessing,
    camId || undefined,
    undefined,
    onConnectError,
    voiceTuning,
    restoreCallMembership
  )
  const setVoiceAudioContainer = v.setAudioContainer
  const setAudioContainer = useCallback((node: HTMLDivElement | null) => {
    setVoiceAudioContainer(node)
  }, [setVoiceAudioContainer])
  const participants = v.participants
  // Пространственная аудио-комната: позиции участников + громкость по расстоянию.
  const spatial = useSpatial(socket, voiceChannelId, user.id, v.setSpatialGains, v.isConnected)

  // --- голосовые каналы ---
  // Личный звонок и голосовая комната — это один микрофон и одна медиа-комната: войти во
  // вторую, не выйдя из первой, нельзя. Раньше вход в комнату молча уводил туда звук, а
  // звонок оставался «живым» и в интерфейсе, и на сервере: собеседник висел в опустевшей
  // комнате, а мы для всех остальных числились занятыми (call_unavailable: busy).
  function notify(message: string) {
    void confirmDialog({ title: message, confirmLabel: 'Понятно', cancelLabel: null })
  }

  // Без активного звонка решение синхронное: вход в комнату не должен ждать
  // микротаск и терять события, отправленные сразу после клика.
  function confirmRoomSwitch(): boolean | Promise<boolean> {
    if (!callPeer) return true
    // Сервер завершает звонок только после успешной проверки входа.
    // Отказ заполненной комнаты должен оставить текущий разговор работающим.
    return confirmDialog({
      title: 'Завершить звонок?',
      message: `Сейчас идёт звонок с ${nameOf(callPeer)}. Завершить его и войти в голосовую комнату?`,
      confirmLabel: 'Завершить и войти'
    })
  }

  function afterRoomSwitch(run: () => void): void {
    const decision = confirmRoomSwitch()
    if (decision === true) run()
    else if (decision instanceof Promise) void decision.then((ok) => { if (ok) run() })
  }

  function joinChannel(channelId: string, label: string) {
    if (!socket?.connected) {
      notify('Нет связи с сервером')
      return
    }
    afterRoomSwitch(() => {
      socket.timeout(5000).emit('voice_join', channelId, (error: Error | null, result?: MediaJoinAck) => {
        if (error || !result?.ok) {
          notify(result && !result.ok ? result.error : 'Сервер не подтвердил вход в голосовую комнату')
          return
        }
        if (callPeer) endCallLocal()
        setVoiceChannelId(channelId)
        setVoiceLabel(label)
      })
    })
  }

  // Войти в пространственную комнату (roomId = "spatial:<serverId>"). Звук — та же медиа-комната;
  // позиции и громкость по расстоянию подхватит useSpatial (по смене voiceChannelId на spatial:*).
  function joinSpatial(roomId: string, label: string) {
    if (!socket?.connected) {
      notify('Нет связи с сервером')
      return
    }
    afterRoomSwitch(() => {
      socket.timeout(5000).emit(
        'spatial_join',
        { room: roomId, x: 0.5, y: 0.5 },
        (error: Error | null, result?: MediaJoinAck) => {
          if (error || !result?.ok) {
            notify(result && !result.ok ? result.error : 'Сервер не подтвердил вход в комнату')
            return
          }
          if (callPeer) endCallLocal()
          setVoiceChannelId(roomId)
          setVoiceLabel(label)
        }
      )
    })
  }

  // Возврат сокета после обрыва транспорта. Сервер держит членство в голосовой
  // комнате VOICE_RECONNECT_GRACE_MS (voiceRecovery.ts) и ждёт, что новый сокет
  // его заберёт; без повторного voice_join окно истекает и звонок в канале
  // заканчивается, хотя медиа-соединение могло пережить обрыв. Личный звонок и
  // пространственная комната сюда не входят — у них свои call_join/spatial_join.
  useEffect(() => {
    if (!socket || !voiceChannelId) return
    if (voiceChannelId.startsWith('dmcall:') || voiceChannelId.startsWith('spatial:')) return
    let disposed = false
    const rejoin = () => {
      socket.timeout(5000).emit('voice_join', voiceChannelId, (error: Error | null, result?: MediaJoinAck) => {
        if (disposed || error || !result?.ok) return
      })
    }
    socket.on('connect', rejoin)
    return () => {
      disposed = true
      socket.off('connect', rejoin)
    }
  }, [socket, voiceChannelId])

  // --- звонки: сигналинг (приём) ---
  useEffect(() => {
    if (!socket) return
    let disposed = false
    let version = 0
    const refresh = () => {
      const request = ++version
      socket.timeout(5000).emit('call_list', null, (error: Error | null, calls?: AvailableCall[]) => {
        if (!disposed && request === version && !error && Array.isArray(calls)) setAvailableCalls(calls)
      })
    }
    const disconnected = () => { version += 1; setAvailableCalls([]) }
    socket.on('connect', refresh)
    socket.on('calls_changed', refresh)
    socket.on('group_dm_update', refresh)
    socket.on('disconnect', disconnected)
    if (socket.connected) refresh()
    return () => {
      disposed = true
      socket.off('connect', refresh)
      socket.off('calls_changed', refresh)
      socket.off('group_dm_update', refresh)
      socket.off('disconnect', disconnected)
    }
  }, [socket])

  useEffect(() => {
    if (!socket) return
    const onRinging = ({ room }: { room: string }) => {
      currentCallRoom.current = room
      setVoiceChannelId(room)
    }
    const onAccepted = ({ room }: { room?: string } = {}) => {
      if (!room || room === currentCallRoom.current) setCallStatus('active')
    }
    const onWaiting = ({ room }: { room: string }) => {
      if (room === currentCallRoom.current && callInProgress.current) setCallStatus('waiting')
    }
    const onDeclined = ({ room, persistent }: { room?: string; persistent?: boolean } = {}) => {
      if (room && room !== voiceChannelId) return
      if (persistent) return
      endCallLocal(false)
      setCallNote('Звонок отклонён')
    }
    const onUnavailable = ({ reason, persistent, room }: { reason?: string; persistent?: boolean; room?: string } = {}) => {
      if (room && room !== voiceChannelId) return
      if (persistent) return
      endCallLocal(false)
      setCallNote(
        reason === 'busy' || reason === 'already_in_call'
          ? 'Пользователь сейчас занят'
          : reason === 'blocked'
            ? 'В звонке есть заблокированный участник'
          : reason === 'timeout'
            ? 'Нет ответа'
            : 'Пользователь не в сети'
      )
    }
    const onIncoming = (payload: IncomingCall) => {
      // Уже в звонке — второй входящий не должен рисоваться поверх активного:
      // принять его всё равно нельзя (сервер ответит already_in_call), поэтому
      // сразу отклоняем, чтобы звонящий получил «занят», а не ждал 45 секунд.
      if (callInProgress.current) {
        socket.emit('call_decline', { toUserId: payload.from.id, room: payload.room })
        return
      }
      incomingGeneration.current++
      setIncomingCall(payload)
      // Звонок ждать не будет: если окна не видно, о нём надо сказать своей плашкой
      // поверх остальных окон — с «Принять» и «Отклонить», чтобы взять трубку можно
      // было не разыскивая приложение.
      if (!appIsInFocus()) {
        void showDesktopToast({
          kind: 'call',
          id: payload.room,
          userId: payload.from.id,
          name: payload.from.displayName || payload.from.username,
          avatarUrl: payload.from.avatarUrl ?? null,
          text: 'Входящий звонок',
        })
      }
    }
    const onCanceled = ({ room }: { room?: string } = {}) =>
      setIncomingCall((current) => (!room || current?.room === room ? null : current))
    // Трубку взяли на другом устройстве. Гасить входящий надо ровно так же, как по
    // отмене: очистка incomingCall снимает и рингтон, и десктопную плашку — этим
    // занимается эффект ниже. Комнату сверяем, чтобы не погасить ДРУГОЙ входящий.
    const onAnsweredElsewhere = ({ room }: { room?: string } = {}) =>
      setIncomingCall((current) => (!room || current?.room === room ? null : current))
    // А это обратная сторона: трубку взяли на другом устройстве, пока в звонке были МЫ.
    // Сервер уже вывел этот сокет из комнаты, поэтому назад ничего не шлём — иначе
    // `call_end` завершил бы звонок и у собеседника.
    const onCallForceLeave = ({ room }: { room?: string } = {}) => {
      if (room && room !== voiceChannelId) return
      endCallLocal()
      setCallNote('Звонок продолжен на другом устройстве')
    }
    const onEnded = ({ room }: { room?: string } = {}) => {
      if (!room || room === currentCallRoom.current) endCallLocal()
    }
    const onParticipantLeft = ({ room, remaining }: { room?: string; remaining?: number } = {}) => {
      if ((room && room !== currentCallRoom.current) || !callInProgress.current) return
      playCallEnd()
      setCallNote('Участник вышел из звонка')
      if (remaining === 1) setCallStatus('waiting')
    }

    const forceLeaveLocal = (message: string) => {
      socket.emit('voice_leave')
      socket.emit('spatial_leave')
      endCallLocal()
      setVoiceLabel('')
      notify(message)
    }
    const onForceLeave = ({ reason }: { reason?: string } = {}) => {
      // 'kicked' всегда идёт в паре с server_access_revoked — тот уже покажет
      // правильное сообщение и сделает уборку, второй alert тут будет лишним/вводящим в заблуждение.
      if (reason === 'kicked') return
      forceLeaveLocal(
        reason === 'channel_deleted'
          ? 'Голосовая комната была удалена.'
          : 'Голосовое соединение прервано, так как вы подключились с другого устройства/вкладки.'
      )
    }
    const onServerAccessRevoked = ({ serverId }: { serverId: string }) => {
      const activeInServer =
        voiceChannelId === `spatial:${serverId}` ||
        servers.some((server) => server.id === serverId && server.channels.some((channel) => channel.id === voiceChannelId))
      if (activeInServer) forceLeaveLocal('Доступ к сообществу отозван. Голосовое соединение завершено.')
    }

    // socket.io не буферизует события за время разрыва: пропущенный call_canceled оставлял
    // «вечный» входящий звонок. После каждого connect сверяем состояние с сервером —
    // тот же приём, что и догрузка сообщений после реконнекта.
    const onConnect = () => {
      // Снимок считался на сервере в момент запроса. Если incoming_call пришёл
      // позже отправки, ответ уже устарел: гасить им живой входящий нельзя.
      const generation = incomingGeneration.current
      socket.emit('call_sync', null, (state?: CallSyncState) => {
        if (incomingGeneration.current !== generation) return
        const incoming = state?.incoming
        // Приглашения нет: сервер подтвердил, что входящий фантомный, гасим.
        if (!incoming?.room) {
          setIncomingCall(null)
          return
        }
        // socket.io не досылает события за время разрыва: incoming_call мог потеряться.
        // Сервер прислал живую комнату и карточку звонящего — восстанавливаем плашку.
        if (callInProgress.current) return
        setIncomingCall((current) => {
          if (current?.room === incoming.room) return current
          if (!incoming.from) return current
          return { from: incoming.from, room: incoming.room!, groupId: incoming.groupId }
        })
      })
    }

    socket.on('connect', onConnect)
    socket.on('call_ringing', onRinging)
    socket.on('call_accepted', onAccepted)
    socket.on('call_waiting', onWaiting)
    socket.on('call_declined', onDeclined)
    socket.on('call_unavailable', onUnavailable)
    socket.on('incoming_call', onIncoming)
    socket.on('call_canceled', onCanceled)
    socket.on('call_answered_elsewhere', onAnsweredElsewhere)
    socket.on('call_force_leave', onCallForceLeave)
    socket.on('call_ended', onEnded)
    socket.on('call_participant_left', onParticipantLeft)
    socket.on('voice_force_leave', onForceLeave)
    socket.on('spatial_force_leave', onForceLeave)
    socket.on('server_access_revoked', onServerAccessRevoked)
    return () => {
      socket.off('connect', onConnect)
      socket.off('call_ringing', onRinging)
      socket.off('call_accepted', onAccepted)
      socket.off('call_waiting', onWaiting)
      socket.off('call_declined', onDeclined)
      socket.off('call_unavailable', onUnavailable)
      socket.off('incoming_call', onIncoming)
      socket.off('call_canceled', onCanceled)
      socket.off('call_answered_elsewhere', onAnsweredElsewhere)
      socket.off('call_force_leave', onCallForceLeave)
      socket.off('call_ended', onEnded)
      socket.off('call_participant_left', onParticipantLeft)
      socket.off('voice_force_leave', onForceLeave)
      socket.off('spatial_force_leave', onForceLeave)
      socket.off('server_access_revoked', onServerAccessRevoked)
    }
  }, [socket, endCallLocal, voiceChannelId, servers])

  // Рингтон играет, пока висит входящий звонок; гаснет при принятии/отклонении/отмене.
  // Плюс жёсткий предохранитель: сервер держит приглашение 45 с (PENDING_CALL_TTL), поэтому
  // «входящий», переживший этот срок, — это потерянный call_canceled, а не живой звонок.
  // Без предохранителя такой звонок звенел бы бесконечно, пока не перезагрузишь страницу.
  useEffect(() => {
    if (!incomingCall) {
      // Звонка больше нет — убираем плашку десктопной сборки. Сама она не прячется:
      // пока звонят, у неё нет причин исчезать, а отбой виден только здесь.
      void hideDesktopToast()
      setRingtoneBlocked(false)
      return
    }
    // Отказ автоплея не прячем: модалка покажет кнопку, и один клик включит звук.
    void startRingtone().then((started) => { if (!started) setRingtoneBlocked(true) })
    const failsafe = setTimeout(() => setIncomingCall(null), INCOMING_CALL_TTL_MS)
    return () => {
      clearTimeout(failsafe)
      stopRingtone()
    }
  }, [incomingCall])

  // Заметка о звонке («отклонён»/«не в сети») гаснет сама
  useEffect(() => {
    if (!callNote) return
    // Причина обрыва звонка должна задержаться дольше обычной заметки: её
    // успевают прочитать, даже если сообщение появилось в фоновой вкладке.
    const t = setTimeout(() => setCallNote(''), callNote === 'Звонок завершён' ? 1800 : 8000)
    return () => clearTimeout(t)
  }, [callNote])

  // Начало отсчёта длительности. Тикает только тот компонент, который показывает
  // время (CallBar/CallScreen), а не весь VoiceProvider.
  useEffect(() => {
    if (callStatus !== 'active' && callStatus !== 'waiting') {
      setCallStartedAt(null)
      return
    }
    setCallStartedAt((previous) => previous ?? Date.now())
  }, [callStatus])

  // --- звонки: действия ---
  const joinCall = useCallback((room: string) => {
    if (!socket?.connected || joiningCallRoom) return
    if (callPeer && voiceChannelId === room) {
      setCallExpanded(true)
      return
    }
    if (callPeer) return
    const attempt = ++joinAttempt.current
    setJoiningCallRoom(room)
    socket.timeout(5000).emit('call_join', { room }, (error: Error | null, result?: {
      ok: boolean; room?: string; groupId?: string; peer?: PersonUser; waiting?: boolean
    }) => {
      if (attempt !== joinAttempt.current) return
      setJoiningCallRoom(null)
      if (error || !result?.ok || !result.peer || result.room !== room) {
        setCallNote('Не удалось присоединиться к звонку')
        return
      }
      callInProgress.current = true
      currentCallRoom.current = room
      setIncomingCall(null)
      setVoiceChannelId(room)
      setCallPeer(result.peer)
      setCallGroupId(result.groupId ?? null)
      setCallStatus(result.waiting ? 'waiting' : 'active')
      setCallNote('')
      setCallExpanded(true)
      setCallChatOpen(false)
    })
  }, [socket, joiningCallRoom, callPeer, voiceChannelId])

  const startCall = useCallback(
    (peer: PersonUser) => {
      if (joiningCallRoom) return
      if (callPeer) { setCallExpanded(true); return }
      const existing = availableCalls.find(call => !call.groupId && call.peerId === peer.id)
      if (existing) { joinCall(existing.room); return }
      joinAttempt.current += 1
      callInProgress.current = true
      if (voiceChannelId && !callPeer) {
        socket?.emit(voiceChannelId.startsWith('spatial:') ? 'spatial_leave' : 'voice_leave')
      }
      socket?.emit('call_invite', { toUserId: peer.id })
      setCallPeer(peer)
      setCallStatus('outgoing')
      setCallNote('')
      setCallExpanded(true)
      setCallChatOpen(false)
    },
    [socket, voiceChannelId, callPeer, availableCalls, joinCall, joiningCallRoom]
  )
  // Звонок всему групповому чату: сервер создаёт комнату сразу и зовёт всех участников
  // одновременно. Свой «собеседник» здесь синтетический — экран звонка держится за
  // callPeer, а показывает при этом группу (см. callGroupId).
  const startGroupCall = useCallback(
    (group: { id: string; name: string; avatarUrl?: string | null }) => {
      if (joiningCallRoom) return
      if (callPeer) { setCallExpanded(true); return }
      const existing = availableCalls.find(call => call.groupId === group.id)
      if (existing) { joinCall(existing.room); return }
      joinAttempt.current += 1
      callInProgress.current = true
      if (voiceChannelId && !callPeer) {
        socket?.emit(voiceChannelId.startsWith('spatial:') ? 'spatial_leave' : 'voice_leave')
      }
      socket?.emit('call_invite_group', { groupId: group.id })
      setCallGroupId(group.id)
      setCallPeer({
        id: 'gdm:' + group.id,
        username: '',
        displayName: group.name,
        avatarUrl: group.avatarUrl ?? null,
      } as PersonUser)
      setCallStatus('outgoing')
      setCallNote('')
      setCallExpanded(true)
      setCallChatOpen(false)
    },
    [socket, voiceChannelId, callPeer, availableCalls, joinCall, joiningCallRoom]
  )

  const acceptCall = useCallback(() => {
    if (!incomingCall) return
    const { from, room, groupId } = incomingCall
    // Если приняли звонок, будучи в голосовом/пространственном канале — выйти из него,
    // иначе сервер продолжит числить нас там (голосовые каналы не связаны с activeCalls).
    if (voiceChannelId) socket?.emit(voiceChannelId.startsWith('spatial:') ? 'spatial_leave' : 'voice_leave')
    setIncomingCall(null)
    // Вход в медиа-комнату ТОЛЬКО после подтверждения сервера. Раньше он был
    // безусловным, и это и рождало дубль голоса: если трубку уже взяли на другом
    // устройстве, сервер этот `call_accept` отвергает, а клиент всё равно заходил в
    // комнату — грант выдан пользователю, а не сессии. Собеседник слышал два голоса.
    const enter = () => {
      callInProgress.current = true
      currentCallRoom.current = room
      setVoiceChannelId(room)
      setCallPeer(from)
      // Звали в группу — экран должен показать её, а не одного лишь позвонившего.
      setCallGroupId(groupId ?? null)
      setCallStatus('active')
      setCallExpanded(true)
      setCallChatOpen(false)
    }
    if (!socket) return
    // Один повторный accept: если ack потерялся, но сервер уже принял этот сокет,
    // идемпотентный обработчик ответит ok. Старый сервер ack не присылает вовсе —
    // после двух таймаутов входим, как раньше, чтобы не сломать совместимость.
    const attemptAccept = (attemptsLeft: number) => {
      socket.timeout(5000).emit(
        'call_accept',
        { toUserId: from.id, room },
        (error: Error | null, result?: { ok?: boolean; reason?: string }) => {
          if (!error && result && result.ok === false) {
            setCallNote(
              result.reason === 'no_invite'
                ? 'Звонок уже принят на другом устройстве'
                : 'Не удалось принять звонок'
            )
            return
          }
          if (error && attemptsLeft > 1) {
            setTimeout(() => attemptAccept(attemptsLeft - 1), 400)
            return
          }
          enter()
        }
      )
    }
    attemptAccept(2)
  }, [socket, incomingCall, voiceChannelId])
  const declineCall = useCallback(() => {
    if (!incomingCall) return
    socket?.emit('call_decline', { toUserId: incomingCall.from.id, room: incomingCall.room })
    setIncomingCall(null)
  }, [socket, incomingCall])
  // Повторный запуск из клика: жест уже даёт браузеру право на звук.
  const retryRingtone = useCallback(() => {
    void startRingtone().then((started) => setRingtoneBlocked(!started))
  }, [])
  const inviteToCall = useCallback(
    (friend: PersonUser) => {
      if (!voiceChannelId) return
      socket?.emit('call_invite', { toUserId: friend.id, room: voiceChannelId })
    },
    [socket, voiceChannelId]
  )

  const value: VoiceCtxValue = {
    voiceChannelId,
    voiceLabel,
    joinChannel,
    joinSpatial,
    spatial,
    leave,
    muted: v.muted,
    toggleMute: () => { void v.toggleMute() },
    deafened: v.deafened,
    toggleDeafen: () => { void v.toggleDeafen() },
    micError: v.micError,
    micIssue: v.micIssue,
    deviceError: v.deviceError,
    clearDeviceError: v.clearDeviceError,
    retryMicrophone: v.retryMicrophone,
    feedbackGuard: v.feedbackGuard,
    noiseSuppressor: v.noiseSuppressor,
    clickSuppressor: v.clickSuppressor,
    participants,
    cameraOn: v.cameraOn,
    toggleCamera: () => { void v.toggleCamera() },
    screenOn: v.screenOn,
    toggleScreen: () => {
      if (v.screenOn) {
        void v.toggleScreen()
      } else if (voiceChannelId && v.isConnected) {
        setScreenShareRequest({ roomId: voiceChannelId })
      }
    },
    videos: v.videos,
    isConnected: v.isConnected,
    volumes: v.volumes,
    setUserVolume: v.setUserVolume,
    mutedUsers: v.mutedUsers,
    setUserMuted: v.setUserMuted,
    micId,
    spkId,
    camId,
    setMicId,
    setSpkId,
    setCamId,
    audioProcessing,
    setAudioProcessing,
    voiceTuning,
    setVoiceTuning,
    callPeer,
    callStatus,
    incomingCall,
    ringtoneBlocked,
    retryRingtone,
    callNote,
    callStartedAt,
    callExpanded,
    setCallExpanded,
    callChatOpen,
    setCallChatOpen,
    startCall,
    startGroupCall,
    callGroupId,
    acceptCall,
    declineCall,
    hangUp,
    inviteToCall,
    availableCalls,
    joiningCallRoom,
    joinCall,
  }

  const live = useMemo<VoiceLiveValue>(
    () => ({ speaking: v.speaking, ping: v.ping, quality: v.quality }),
    [v.speaking, v.ping, v.quality]
  )

  return (
    <LiveCtx.Provider value={live}>
      <Ctx.Provider value={value}>
        {children}
      {screenShareRequest && screenShareRequest.roomId === voiceChannelId && v.isConnected && !v.screenOn && (
        <ScreenShareSettingsModal
          initialSettings={screenShareSettings}
          onClose={(cancelPending) => {
            setScreenShareRequest(null)
            if (cancelPending) void v.setScreenEnabled(false).catch(() => {})
          }}
          onStart={async (settings) => {
            setScreenShareSettings(settings)
            try {
              localStorage.setItem(SCREEN_SHARE_STORAGE_KEY, JSON.stringify(settings))
            } catch {
              // Keep the selection for this session when storage is unavailable.
            }
            await v.setScreenEnabled(true, settings)
            setScreenShareRequest((current) => current === screenShareRequest ? null : current)
          }}
        />
      )}
      <div
        ref={setAudioContainer}
        style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
        aria-hidden
      />
      </Ctx.Provider>
    </LiveCtx.Provider>
  )
}
