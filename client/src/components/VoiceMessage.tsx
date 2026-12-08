import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Icon } from './ui/Icon'
import { cx } from '../lib/ui'

// Кастомный плеер голосового сообщения: круглая кнопка play/pause + звуковая дорожка
// (вертикальные столбики). Высоты столбиков берём из реальной амплитуды звука
// (Web Audio decodeAudioData); пока не декодировано или при ошибке — детерминированная
// «псевдоволна» от ссылки (всегда выглядит как дорожка). Заполняются по мере проигрывания.

// Один общий AudioContext на всё приложение — браузер ограничивает их число.
let sharedCtx: AudioContext | null = null
function audioCtx(): AudioContext | null {
  try {
    const Ctor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    if (!sharedCtx) sharedCtx = new Ctor()
    return sharedCtx
  } catch {
    return null
  }
}

const BARS = 40

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}
// Запасная «волна» (детерминированно от ссылки), пока не декодирована настоящая
function seededBars(seed: string, n: number): number[] {
  let x = Math.abs(hashStr(seed)) || 1
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out.push(0.28 + ((x % 1000) / 1000) * 0.72)
  }
  return out
}

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export default function VoiceMessage({ src }: { src: string }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [bars, setBars] = useState<number[]>(() => seededBars(src, BARS))
  const [playing, setPlaying] = useState(false)
  const [cur, setCur] = useState(0)
  const [dur, setDur] = useState(0)

  // Реальная волна + точная длительность. У webm от MediaRecorder audio.duration часто
  // Infinity, а длительность декодированного буфера корректна — используем её.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch(src)
        const buf = await res.arrayBuffer()
        const ctx = audioCtx()
        if (!ctx) return
        const audioBuf = await ctx.decodeAudioData(buf)
        if (cancelled) return
        setDur(audioBuf.duration)
        const data = audioBuf.getChannelData(0)
        const block = Math.max(1, Math.floor(data.length / BARS))
        const peaks: number[] = []
        for (let i = 0; i < BARS; i++) {
          let sum = 0
          for (let j = 0; j < block; j++) sum += Math.abs(data[i * block + j] || 0)
          peaks.push(sum / block)
        }
        const max = Math.max(...peaks) || 1
        setBars(peaks.map((p) => Math.max(0.12, p / max)))
      } catch {
        /* оставляем псевдоволну; проигрывание всё равно работает */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [src])

  function toggle() {
    const a = audioRef.current
    if (!a) return
    if (a.paused) void a.play()
    else a.pause()
  }
  function seek(e: MouseEvent<HTMLDivElement>) {
    const a = audioRef.current
    if (!a || !dur) return
    const rect = e.currentTarget.getBoundingClientRect()
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    a.currentTime = frac * dur
    setCur(frac * dur)
  }

  const progress = dur ? cur / dur : 0

  return (
    <div className="ms-voice">
      <button
        type="button"
        className="ms-voice-play"
        onClick={toggle}
        aria-label={playing ? 'Пауза' : 'Воспроизвести'}
      >
        <Icon name={playing ? 'pause' : 'play'} size={16} />
      </button>
      <div
        className="ms-voice-wave"
        role="slider"
        tabIndex={0}
        aria-label="Позиция воспроизведения"
        aria-valuemin={0}
        aria-valuemax={Math.round(dur)}
        aria-valuenow={Math.round(cur)}
        onClick={seek}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          const audio = audioRef.current
          if (!audio || !dur) return
          event.preventDefault()
          const next = Math.min(dur, Math.max(0, audio.currentTime + (event.key === 'ArrowRight' ? 5 : -5)))
          audio.currentTime = next
          setCur(next)
        }}
      >
        {bars.map((h, i) => (
          <span
            key={i}
            className={cx('ms-voice-bar', (i + 0.5) / BARS <= progress && 'played')}
            style={{ height: `${Math.round(h * 100)}%` }}
          />
        ))}
      </div>
      <span className="ms-voice-time">{fmt(playing || cur > 0 ? cur : dur)}</span>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (isFinite(d) && d > 0) setDur((prev) => prev || d)
        }}
        onEnded={() => {
          setPlaying(false)
          setCur(0)
        }}
      />
    </div>
  )
}
