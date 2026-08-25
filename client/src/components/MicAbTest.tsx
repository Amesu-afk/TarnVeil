import { useEffect, useRef, useState } from 'react'
import {
  MicAbRecorder,
  prepareBlindMicAb,
  type MicAbMode,
  type PreparedMicAb,
} from '../lib/audio/micAbRecorder'
import {
  clickSuppressionV2ModeFromStorage,
  setClickSuppressionV2Mode,
} from '../lib/audio/clickSuppressor'

const RECORDING_SECONDS = 15

interface Props {
  deviceId: string
  disabled?: boolean
  disabledReason?: string
}

interface PlaybackResult extends PreparedMicAb {
  rawUrl: string
  aUrl: string
  bUrl: string
  eventsUrl: string
}

type Phase = 'idle' | 'starting' | 'recording' | 'processing'
type Choice = 'A' | 'B' | 'same'

function modeLabel(mode: MicAbMode): string {
  return mode === 'quiet-only' ? 'новый quiet-only' : 'текущий full'
}

function gainDb(gain: number): string {
  const value = 20 * Math.log10(Math.max(gain, 1e-9))
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)} дБ`
}

export default function MicAbTest({ deviceId, disabled, disabledReason }: Props) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [secondsLeft, setSecondsLeft] = useState(RECORDING_SECONDS)
  const [error, setError] = useState('')
  const [result, setResult] = useState<PlaybackResult | null>(null)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [activeMode, setActiveMode] = useState<MicAbMode>(() => clickSuppressionV2ModeFromStorage())
  const [applyMessage, setApplyMessage] = useState('')
  const sessionRef = useRef<MicAbRecorder | null>(null)
  const finishingRef = useRef(false)
  const stopTimerRef = useRef<number | null>(null)
  const tickTimerRef = useRef<number | null>(null)
  const endsAtRef = useRef(0)
  const aRef = useRef<HTMLAudioElement | null>(null)
  const bRef = useRef<HTMLAudioElement | null>(null)
  const rawRef = useRef<HTMLAudioElement | null>(null)

  const clearTimers = () => {
    if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current)
    if (tickTimerRef.current !== null) window.clearInterval(tickTimerRef.current)
    stopTimerRef.current = null
    tickTimerRef.current = null
  }

  async function finishRecording(): Promise<void> {
    if (finishingRef.current) return
    const session = sessionRef.current
    if (!session) return
    finishingRef.current = true
    sessionRef.current = null
    clearTimers()
    setPhase('processing')
    try {
      const prepared = prepareBlindMicAb(await session.stop())
      const next: PlaybackResult = {
        ...prepared,
        rawUrl: URL.createObjectURL(new Blob([prepared.rawWav], { type: 'audio/wav' })),
        aUrl: URL.createObjectURL(new Blob([prepared.aWav], { type: 'audio/wav' })),
        bUrl: URL.createObjectURL(new Blob([prepared.bWav], { type: 'audio/wav' })),
        eventsUrl: URL.createObjectURL(new Blob([prepared.eventsJson], { type: 'application/json' })),
      }
      setChoice(null)
      setRevealed(false)
      setApplyMessage('')
      setResult(next)
      setPhase('idle')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось подготовить A/B')
      setPhase('idle')
    } finally {
      finishingRef.current = false
    }
  }

  async function startRecording(): Promise<void> {
    if (disabled || phase !== 'idle') return
    setError('')
    setResult(null)
    setChoice(null)
    setRevealed(false)
    setApplyMessage('')
    setPhase('starting')
    try {
      const session = await MicAbRecorder.start(deviceId)
      sessionRef.current = session
      endsAtRef.current = performance.now() + RECORDING_SECONDS * 1_000
      setSecondsLeft(RECORDING_SECONDS)
      setPhase('recording')
      tickTimerRef.current = window.setInterval(() => {
        setSecondsLeft(Math.max(0, Math.ceil((endsAtRef.current - performance.now()) / 1_000)))
      }, 200)
      stopTimerRef.current = window.setTimeout(() => { void finishRecording() }, RECORDING_SECONDS * 1_000)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Не удалось начать A/B-запись')
      setPhase('idle')
    }
  }

  async function cancelRecording(): Promise<void> {
    clearTimers()
    const session = sessionRef.current
    sessionRef.current = null
    if (session) await session.discard().catch(() => {})
    setPhase('idle')
  }

  const pauseOthers = (current: HTMLAudioElement | null) => {
    for (const audio of [aRef.current, bRef.current, rawRef.current]) {
      if (audio && audio !== current) audio.pause()
    }
  }

  const choose = (value: Choice) => {
    setChoice(value)
    setRevealed(true)
  }

  const applyMode = (mode: MicAbMode) => {
    if (!setClickSuppressionV2Mode(mode)) {
      setApplyMessage('Не удалось сохранить режим в этом браузере.')
      return
    }
    setActiveMode(mode)
    setApplyMessage(`Режим ${modeLabel(mode)} включится в следующем тесте или звонке.`)
  }

  useEffect(() => {
    return () => {
      clearTimers()
      void sessionRef.current?.discard()
      sessionRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!result) return
    return () => {
      URL.revokeObjectURL(result.rawUrl)
      URL.revokeObjectURL(result.aUrl)
      URL.revokeObjectURL(result.bUrl)
      URL.revokeObjectURL(result.eventsUrl)
    }
  }, [result])

  const busy = phase !== 'idle'
  return (
    <div className="mic-test-diagnostics mic-ab-capture">
      <div className="mic-ab-head">
        <div>
          <strong>Слепой A/B: full против quiet-only</strong>
          <span>Один сырой вход, две параллельные ветки production v33</span>
        </div>
        {phase === 'recording' && <strong className="mic-ab-countdown">{secondsLeft} с</strong>}
      </div>

      {phase === 'idle' && !result && (
        <ol className="mic-ab-instructions">
          <li>Сначала говорите чисто без щелчков.</li>
          <li>Продолжая говорить, кликайте мышью и печатайте.</li>
          <li>В конце замолчите и повторите мышь с клавиатурой в паузе.</li>
        </ol>
      )}

      {phase === 'starting' && <div className="settings-hint">Загружаю две независимые копии v33…</div>}
      {phase === 'recording' && (
        <div className="settings-hint">Запись идёт автоматически 15 секунд. Монитор микрофона выключен.</div>
      )}
      {phase === 'processing' && <div className="settings-hint">Выравниваю длительность и громкость, перемешиваю A/B…</div>}

      <div className="settings-row mic-ab-actions">
        {!busy && (
          <button type="button" className="ghost-btn" onClick={() => void startRecording()} disabled={disabled}>
            {result ? 'Записать заново' : 'Записать 15 секунд'}
          </button>
        )}
        {phase === 'recording' && (
          <button type="button" className="ghost-btn" onClick={() => void cancelRecording()}>
            Отменить
          </button>
        )}
      </div>
      {disabled && disabledReason && <div className="settings-hint">{disabledReason}</div>}
      {error && <div className="form-msg error">{error}</div>}

      {result && (
        <div className="mic-ab-result">
          <div className="mic-ab-players">
            <label className="mic-ab-player">
              <strong>Вариант A</strong>
              <audio ref={aRef} controls preload="metadata" src={result.aUrl} onPlay={() => pauseOthers(aRef.current)} />
            </label>
            <label className="mic-ab-player">
              <strong>Вариант B</strong>
              <audio ref={bRef} controls preload="metadata" src={result.bUrl} onPlay={() => pauseOthers(bRef.current)} />
            </label>
          </div>

          {!revealed ? (
            <>
              <div className="settings-hint">Сначала выберите вариант, где голос целее, а мышь и клавиатура тише.</div>
              <div className="mic-test-ab">
                <button type="button" className="ghost-btn" onClick={() => choose('A')}>Лучше A</button>
                <button type="button" className="ghost-btn" onClick={() => choose('B')}>Лучше B</button>
                <button type="button" className="ghost-btn" onClick={() => choose('same')}>Одинаково</button>
              </div>
              <button type="button" className="link-btn mic-ab-reveal" onClick={() => setRevealed(true)}>
                Раскрыть без выбора
              </button>
            </>
          ) : (
            <div className="mic-ab-verdict">
              <strong>A — {modeLabel(result.aMode)}; B — {modeLabel(result.bMode)}</strong>
              {choice && (
                <span>
                  Ваш выбор: {choice === 'same' ? 'варианты звучат одинаково' : `вариант ${choice}`}.
                </span>
              )}
              <span>
                Выравнивание уровня: full {gainDb(result.fullGain)}, quiet-only {gainDb(result.quietOnlyGain)}.
              </span>
              <span>Сейчас для обычного микрофона выбран: {modeLabel(activeMode)}.</span>
              <div className="mic-test-ab">
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={activeMode === 'quiet-only'}
                  onClick={() => applyMode('quiet-only')}
                >
                  Включить quiet-only
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={activeMode === 'full'}
                  onClick={() => applyMode('full')}
                >
                  Вернуть full
                </button>
              </div>
              {applyMessage && <span>{applyMessage}</span>}
            </div>
          )}

          <details className="mic-ab-raw">
            <summary>Сырой микрофон для контроля</summary>
            <audio ref={rawRef} controls preload="metadata" src={result.rawUrl} onPlay={() => pauseOthers(rawRef.current)} />
          </details>
          <div className="mic-ab-downloads">
            <a className="ghost-btn" href={result.aUrl} download="tarnveil-ab-A.wav">Скачать A</a>
            <a className="ghost-btn" href={result.bUrl} download="tarnveil-ab-B.wav">Скачать B</a>
            <a className="ghost-btn" href={result.rawUrl} download="tarnveil-ab-raw.wav">Скачать raw</a>
            <a className="ghost-btn" href={result.eventsUrl} download="tarnveil-ab-events.json">
              Скачать события
            </a>
          </div>
        </div>
      )}
    </div>
  )
}
