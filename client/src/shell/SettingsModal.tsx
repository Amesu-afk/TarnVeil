import { useEffect, useRef, useState } from 'react'
import Modal from '../components/ui/Modal'
import { api, IS_DESKTOP } from '../lib/net/api'
import SettingsNotificationsPanel from './SettingsNotificationsPanel'
import SettingsLanguagePanel from './SettingsLanguagePanel'
import SettingsPrivacyPanel from './SettingsPrivacyPanel'
import SettingsUpdatesPanel from './SettingsUpdatesPanel'
import SettingsAboutPanel from './SettingsAboutPanel'
import SettingsAccountPanel from './SettingsAccountPanel'
import SettingsProfilePanel from './SettingsProfilePanel'
import { useDesktopUpdate } from '../components/DesktopUpdatePrompt'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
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


// Порог мобильной раскладки настроек. ОБЯЗАН совпадать с @media в shell.css:
// там настройки превращаются в полноэкранный лист, а здесь по нему выбирается
// размер аватара (он задаётся инлайновым стилем, и CSS-правило его не перебьёт).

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

// Настройки аккаунта, разбитые на вкладки (навигация слева, как в Discord):
// профиль, голос и звук, уведомления, приватность, аккаунт.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»);
// initialTab — чтобы гостевой баннер открывал сразу вкладку «Аккаунт».
// Тон — точным числом, шум — округлённо и с «≈»: у щелчка нет частоты, у него
// есть центр энергии, и точность до герца тут была бы враньём.

export default function SettingsModal({ onClose, initialTab }: { onClose: () => void; initialTab?: SettingsTab }) {
  const { user, token, onUserUpdate } = useAppCtx()
  const voice = useVoiceCtx()
  const androidUpdate = useAndroidUpdate()
  const desktopUpdate = useDesktopUpdate()
  // Должно совпадать с TarnMedia: браузеры на телефонах и планшетах используют
  // прямую дорожку микрофона, хотя Capacitor там сообщает platform = web.
  const androidAudioPath = isMobileAudioPath()
  const voiceCallActive = !!voice.voiceChannelId || voice.callStatus !== null || voice.incomingCall !== null

  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'profile')
  const [msg, setMsg] = useState('')

  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [spks, setSpks] = useState<MediaDeviceInfo[]>([])

  // Тонкая настройка микрофона + живой тест уровня
  const [micTestOn, setMicTestOn] = useState(false)
  // Оба состояния питают ТЕКСТ под режимом («работает» / «не удалось включить»),
  // а не отладочную панель: та вместе с A/B «сырой ↔ обработанный» была оснасткой
  // для сравнения нашей модели с прежним «Умным» и убрана вместе с ним.
  const [micTestNoiseSuppressor, setMicTestNoiseSuppressor] = useState<boolean | null>(null)
  const [micTestClickSuppressor, setMicTestClickSuppressor] = useState<boolean | null>(null)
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

  const [updateMessage, setUpdateMessage] = useState('')

  // Сообщение-результат относится к конкретному действию — при смене вкладки убираем
  function switchTab(next: SettingsTab) {
    setTab(next)
    setMsg('')
    // Раскрытый логин и пароль кода прячут сами панели при размонтировании.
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
          {tab === 'profile' && <SettingsProfilePanel />}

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
            <SettingsNotificationsPanel user={user} onToggle={toggleNotifPref} />
          )}

          {tab === 'language' && <SettingsLanguagePanel />}

          {tab === 'privacy' && <SettingsPrivacyPanel />}

          {tab === 'updates' && (
            <SettingsUpdatesPanel
              desktopUpdate={desktopUpdate}
              androidUpdate={androidUpdate}
              updateMessage={updateMessage}
              onCheckDesktop={() => void checkDesktopUpdate()}
              onCheckAndroid={() => void checkAndroidUpdate()}
              onOpenAbout={() => switchTab('about')}
            />
          )}

          {tab === 'about' && <SettingsAboutPanel />}

          {tab === 'account' && <SettingsAccountPanel onClose={onClose} />}

          {msg && <div className="add-friend-msg" style={{ marginTop: 10 }}>{msg}</div>}
        </div>
      </div>
      </Modal>
    </>
  )
}
