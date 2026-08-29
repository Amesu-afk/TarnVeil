import { useEffect, useRef, useState } from 'react'
import {
  noiseDatasetBridge,
  RawNoiseRecorder,
  type NoiseDatasetCategory,
  type NoiseDatasetCounts,
  type NoiseDatasetStatus,
} from '../lib/audio/noiseDataset'

interface Props {
  deviceId: string
  disabled: boolean
  onBeforeRecord: () => void
}

const EMPTY_COUNTS: NoiseDatasetCounts = { mouse: 0, keyboard: 0, breath: 0, room: 0 }

const TASKS: Array<{
  category: NoiseDatasetCategory
  title: string
  seconds: number
  instruction: string
}> = [
  { category: 'mouse', title: 'Мышь', seconds: 20, instruction: 'Кликайте разными кнопками и с разной силой, иногда делайте двойной клик.' },
  { category: 'keyboard', title: 'Клавиатура', seconds: 20, instruction: 'Печатайте в обычном темпе, нажимайте пробел, Enter и отдельные клавиши.' },
  { category: 'breath', title: 'Дыхание', seconds: 15, instruction: 'Дышите как обычно, затем чуть сильнее и под разным углом к микрофону.' },
  { category: 'room', title: 'Фон комнаты', seconds: 15, instruction: 'Ничего не делайте: оставьте вентилятор, шипение и привычный фон комнаты.' },
]

export default function NoiseDatasetRecorder({ deviceId, disabled, onBeforeRecord }: Props) {
  const bridge = noiseDatasetBridge()
  const recorderRef = useRef<RawNoiseRecorder | null>(null)
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)
  const stoppingRef = useRef(false)
  const [status, setStatus] = useState<NoiseDatasetStatus | null>(null)
  const [active, setActive] = useState<NoiseDatasetCategory | null>(null)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!bridge) return
    let alive = true
    bridge.status()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch((error) => {
        if (alive) setMessage(error instanceof Error ? error.message : 'Не удалось проверить папку набора')
      })
    return () => {
      alive = false
    }
  }, [bridge])

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current)
    void recorderRef.current?.discard()
    recorderRef.current = null
  }, [])

  async function stopAndSave(category: NoiseDatasetCategory) {
    if (!bridge || stoppingRef.current) return
    stoppingRef.current = true
    setPhase('saving')
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    try {
      const recorder = recorderRef.current
      recorderRef.current = null
      if (!recorder) throw new Error('Запись не была запущена')
      const recording = await recorder.stop()
      if (recording.metadata.durationMs < 2000) throw new Error('Запись короче 2 секунд — попробуйте ещё раз')
      if (recording.metadata.peak < 0.0005) throw new Error('Микрофон почти ничего не записал — проверьте выбранное устройство')
      const saved = await bridge.saveSample(category, recording.wav, recording.metadata)
      setStatus({ root: saved.root, counts: saved.counts })
      setMessage(`Сохранено: ${saved.filePath}`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Не удалось сохранить запись')
    } finally {
      stoppingRef.current = false
      setActive(null)
      setPhase('idle')
      setElapsed(0)
    }
  }

  async function start(task: (typeof TASKS)[number]) {
    if (!bridge || disabled || phase !== 'idle') return
    setMessage('')
    setActive(task.category)
    setPhase('starting')
    onBeforeRecord()
    try {
      const recorder = await RawNoiseRecorder.start(deviceId)
      recorderRef.current = recorder
      // start() выполняется только из пользовательского обработчика; React Compiler
      // ошибочно относит эту строку к render из-за вложенной async-функции.
      // eslint-disable-next-line react-hooks/purity
      startedAtRef.current = performance.now()
      setElapsed(0)
      setPhase('recording')
      timerRef.current = window.setInterval(() => {
        const next = (performance.now() - startedAtRef.current) / 1000
        setElapsed(next)
        if (next >= task.seconds) void stopAndSave(task.category)
      }, 100)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Не удалось включить микрофон')
      setActive(null)
      setPhase('idle')
    }
  }

  if (!bridge) return null

  const counts = status?.counts ?? EMPTY_COUNTS
  const currentTask = TASKS.find((task) => task.category === active)
  const progress = currentTask ? Math.min(100, (elapsed / currentTask.seconds) * 100) : 0

  return (
    <>
      <label className="settings-label">Дообучение нашей SmartNet</label>
      <div className="noise-dataset-card">
      <div className="noise-dataset-head">
        <div>
          <strong>Образцы для SmartNet Stage 3</strong>
          <span>Записываются только локально в {status?.root ?? 'папку на диске E:'}</span>
        </div>
        {status && (
          <button type="button" className="ghost-btn" onClick={() => void bridge.openFolder()} disabled={phase !== 'idle'}>
            Открыть папку
          </button>
        )}
      </div>

      <div className="noise-dataset-warning">
        Не говорите во время записи. Нужны только шумы — голос в набор не попадёт.
      </div>

      <div className="noise-dataset-tasks">
        {TASKS.map((task) => {
          const isActive = active === task.category
          return (
            <div className="noise-dataset-task" key={task.category}>
              <div className="noise-dataset-task-copy">
                <strong>{task.title} · {task.seconds} с</strong>
                <span>{task.instruction}</span>
              </div>
              <span className="noise-dataset-count">{counts[task.category]} зап.</span>
              <button
                type="button"
                className={isActive ? 'btn-danger small' : 'primary small'}
                disabled={disabled || (active !== null && !isActive) || phase === 'starting' || phase === 'saving'}
                onClick={() => isActive ? void stopAndSave(task.category) : void start(task)}
              >
                {isActive
                  ? phase === 'starting'
                    ? 'Запуск…'
                    : phase === 'saving'
                      ? 'Сохранение…'
                      : `Стоп · ${Math.max(0, task.seconds - elapsed).toFixed(1)} с`
                  : 'Записать'}
              </button>
            </div>
          )
        })}
      </div>

      {active && (
        <div className="noise-dataset-progress" aria-label={`Записано ${Math.round(progress)}%`}>
          <span style={{ width: `${progress}%` }} />
        </div>
      )}
      {disabled && <div className="settings-hint">Закончите звонок перед записью: второй захват микрофона может нарушить звук разговора.</div>}
      {message && <div className="settings-hint noise-dataset-message">{message}</div>}
      </div>
    </>
  )
}
