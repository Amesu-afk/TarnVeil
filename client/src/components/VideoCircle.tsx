import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Icon } from './ui/Icon'
import { cx } from '../lib/ui'
import { videoPoster } from '../lib/videoFrame'

// Круглое видеосообщение («кружок»): квадратное видео, обрезанное в круг, с кнопкой
// play/pause по центру и кольцом прогресса по краю. Звук есть (в отличие от превью).
// Проигрывание начинается по клику (жест пользователя) — политика автоплей не мешает.
// По кольцу (у края) можно перематывать: клик/протяжка задают позицию по углу.

const R = 90 // радиус кольца прогресса (viewBox 200×200; втянут от края, чтобы кольцо и
// головка с ореолом помещались и не срезались обрезкой видео по кругу)
const CIRCUMFERENCE = 2 * Math.PI * R
const EDGE_FRAC = 0.6 // ближе к центру — play/pause, дальше — перемотка
const POSTER_PROBES = [0.12, 0.3, 0.5]

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export default function VideoCircle({ src }: { src: string }) {
  // A fresh player per attachment also handles cached media events arriving
  // before passive effects. Resetting state in an effect could erase its poster.
  return <VideoCirclePlayer key={src} src={src} />
}

function VideoCirclePlayer({ src }: { src: string }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const fillRef = useRef<SVGCircleElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const scrubbingRef = useRef(false)
  const didScrubRef = useRef(false)
  const anchorRef = useRef({ wall: 0, media: 0 }) // опора для интерполяции позиции
  const playedRef = useRef(false)
  const posterDoneRef = useRef(false)
  const posterRetryRef = useRef(0)
  const posterPositionRef = useRef(false)
  const posterFrameRef = useRef<{ video: HTMLVideoElement; id: number } | null>(null)
  const posterTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [poster, setPoster] = useState<{ src: string; image: string } | null>(null)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [scrubbing, setScrubbing] = useState(false)
  const [cur, setCur] = useState(0)
  const [dur, setDur] = useState(0)

  function toggle() {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      // Preview probes must not skip the beginning when the user presses play.
      if (posterPositionRef.current) { posterPositionRef.current = false; v.currentTime = 0 }
      void v.play().catch(() => {})
    }
    else v.pause()
  }

  function cancelPosterWait() {
    const pending = posterFrameRef.current
    if (pending) pending.video.cancelVideoFrameCallback?.(pending.id)
    posterFrameRef.current = null
    clearTimeout(posterTimerRef.current)
  }

  function capturePoster(video: HTMLVideoElement) {
    if (video !== videoRef.current || posterDoneRef.current || playedRef.current || didScrubRef.current || !video.paused || video.seeking || video.currentTime > 0.51) return
    const image = videoPoster(video, posterRetryRef.current < POSTER_PROBES.length)
    if (!image) {
      // Older recordings can contain an empty canvas frame at their start.
      // Decoder/camera startup time varies. Bound the probes to half a second;
      // a genuinely dark clip still keeps its frame after the last attempt.
      if (posterRetryRef.current < POSTER_PROBES.length && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const time = POSTER_PROBES[posterRetryRef.current++]
        posterPositionRef.current = true
        try { video.currentTime = isFinite(video.duration) && video.duration > 0 ? Math.min(time, video.duration * 0.8) : time } catch { /* not seekable */ }
      }
      return
    }
    posterDoneRef.current = true
    setPoster({ src, image })
  }

  function preparePoster(video: HTMLVideoElement) {
    if (video !== videoRef.current || posterDoneRef.current || playedRef.current || didScrubRef.current || posterFrameRef.current) return
    if (typeof video.requestVideoFrameCallback !== 'function') { capturePoster(video); return }
    // loadeddata/seeked may precede Android's decoded surface. Read pixels
    // when the frame reaches the compositor, before marking the poster ready.
    const complete = () => { cancelPosterWait(); capturePoster(video) }
    posterFrameRef.current = { video, id: video.requestVideoFrameCallback(complete) }
    // Offscreen or older WebViews may not deliver a compositor callback.
    posterTimerRef.current = setTimeout(complete, 200)
  }

  useEffect(() => {
    const video = videoRef.current
    return () => { cancelPosterWait(); video?.pause() }
  }, [])

  useEffect(() => {
    function otherCircleStarted(event: Event) {
      if ((event as CustomEvent<HTMLVideoElement>).detail === videoRef.current) return
      if (videoRef.current && !videoRef.current.paused) videoRef.current.pause()
      setExpanded(false)
    }
    window.addEventListener('tarnveil:circle-play', otherCircleStarted)
    return () => window.removeEventListener('tarnveil:circle-play', otherCircleStarted)
  }, [])

  useEffect(() => {
    const box = boxRef.current
    const list = box?.closest<HTMLElement>('.ms-msgs')
    if (!expanded || !box || !list) return
    const reveal = () => {
      const rect = box.getBoundingClientRect()
      const viewport = list.getBoundingClientRect()
      if (rect.height > viewport.height || rect.top < viewport.top) list.scrollTop += rect.top - viewport.top
      else if (rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom
    }
    // Follow the size transition so the last message stays above the composer.
    // A reading gesture stops the follow immediately; it only runs during growth.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    let timer = 0
    const stop = () => {
      observer?.disconnect()
      window.clearTimeout(timer)
      list.removeEventListener('wheel', stop)
      list.removeEventListener('touchmove', stop)
    }
    observer?.observe(box)
    reveal()
    list.addEventListener('wheel', stop, { passive: true })
    list.addEventListener('touchmove', stop, { passive: true })
    timer = window.setTimeout(stop, 400)
    return stop
  }, [expanded])

  // Плавное кольцо. Два источника рывков убраны: (1) currentTime у видео обновляется скачками
  // (частота кадров ролика, ~30/с) — позицию ПРЕДСКАЗЫВАЕМ по настенным часам от опорной точки,
  // мягко ресинхронизируясь при большом расхождении (перемотка/зависание); (2) ре-рендер React
  // 60 раз в секунду — во время игры вообще не трогаем состояние, а пишем в DOM напрямую
  // (strokeDashoffset у дуги и текст таймера). React-состояние синхронизируем только на паузе.
  useEffect(() => {
    if (!playing) return
    const fillEl = fillRef.current
    const timeEl = timeRef.current
    const v0 = videoRef.current
    anchorRef.current = { wall: performance.now(), media: v0 ? v0.currentTime : 0 }
    let raf = 0
    const tick = (now: number) => {
      const v = videoRef.current
      if (v && !scrubbingRef.current) {
        const rate = v.playbackRate || 1
        let predicted = anchorRef.current.media + ((now - anchorRef.current.wall) / 1000) * rate
        const actual = v.currentTime
        if (Math.abs(predicted - actual) > 0.2) {
          anchorRef.current = { wall: now, media: actual } // рассинхрон — переопираемся
          predicted = actual
        }
        const dur = v.duration || 0
        if (dur) predicted = Math.min(predicted, dur)
        const prog = dur ? predicted / dur : 0
        if (fillEl) fillEl.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - prog))
        if (timeEl) timeEl.textContent = fmt(dur ? Math.max(0, dur - predicted) : 0)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      // Отдаём управление dashoffset обратно React (атрибут из render) для паузы/перемотки.
      if (fillEl) fillEl.style.strokeDashoffset = ''
    }
  }, [playing])

  // Геометрия относительно центра круга: угол от «12 часов» по часовой стрелке (кольцо
  // рисуется с rotate(-90deg), т.е. прогресс 0 — сверху и растёт по часовой) и доля радиуса.
  function geom(clientX: number, clientY: number): { frac: number; rFrac: number } {
    const rect = boxRef.current!.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const dx = clientX - cx
    const dy = clientY - cy
    let ang = Math.atan2(dx, -dy) // 0 сверху, по часовой — положительный
    if (ang < 0) ang += Math.PI * 2
    const dist = Math.hypot(dx, dy)
    return { frac: ang / (Math.PI * 2), rFrac: dist / (rect.width / 2) }
  }
  function seekTo(clientX: number, clientY: number) {
    const v = videoRef.current
    if (!v || !dur || !boxRef.current) return
    const { frac } = geom(clientX, clientY)
    const t = frac * dur
    v.currentTime = t
    setCur(t)
    // Мгновенно рисуем кольцо/таймер в DOM: во время игры атрибут из render перекрыт
    // инлайновым стилем от rAF, поэтому обновляем именно его.
    if (fillRef.current) fillRef.current.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - frac))
    if (timeRef.current) timeRef.current.textContent = fmt(Math.max(0, dur - t))
  }
  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    didScrubRef.current = false
    if (!boxRef.current || !dur) return
    const { rFrac } = geom(e.clientX, e.clientY)
    if (rFrac < EDGE_FRAC) return // центр — оставляем play/pause по клику видео
    e.preventDefault()
    posterPositionRef.current = false
    cancelPosterWait()
    scrubbingRef.current = true
    didScrubRef.current = true
    setScrubbing(true)
    try {
      boxRef.current.setPointerCapture(e.pointerId)
    } catch {
      /* некоторые окружения без Pointer Capture — перемотка всё равно сработает по клику */
    }
    seekTo(e.clientX, e.clientY)
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (scrubbingRef.current) seekTo(e.clientX, e.clientY)
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!scrubbingRef.current) return
    scrubbingRef.current = false
    setScrubbing(false)
    // На паузе отдаём кольцо обратно React (снимаем инлайновый стиль от перемотки); во время
    // игры его дальше ведёт rAF (и сам переопрётся на новую позицию).
    if (!playing && fillRef.current) fillRef.current.style.strokeDashoffset = ''
    try {
      boxRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      /* см. выше */
    }
  }

  const progress = dur ? Math.min(1, cur / dur) : 0
  const remaining = playing || cur > 0 ? Math.max(0, dur - cur) : dur
  // Головка воспроизведения на кольце: 0 — сверху, дальше по часовой (как заполняется fill).
  const phi = progress * 2 * Math.PI
  const handleX = 100 + R * Math.sin(phi)
  const handleY = 100 - R * Math.cos(phi)

  return (
    <div
      ref={boxRef}
      className={cx(
        'ms-video-circle',
        scrubbing && 'scrubbing',
        playing && 'playing',
        expanded && 'expanded',
        // Не запущено или досмотрено (cur сбрасывается в 0 по окончании) — кольца и головки нет
        !playing && !scrubbing && cur <= 0 && 'idle',
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <video
        ref={videoRef}
        src={src}
        crossOrigin="anonymous"
        poster={poster?.src === src ? poster.image : undefined}
        playsInline
        preload="auto"
        onClick={() => {
          if (didScrubRef.current) {
            didScrubRef.current = false
            return // это была перемотка по кольцу, не play/pause
          }
          toggle()
        }}
        onPlay={(e) => {
          cancelPosterWait()
          playedRef.current = true
          setPlaying(true)
          setExpanded(true)
          window.dispatchEvent(new CustomEvent('tarnveil:circle-play', { detail: e.currentTarget }))
        }}
        onPause={(e) => {
          setPlaying(false)
          setCur(e.currentTarget.currentTime) // на паузе показываем точную позицию
        }}
        onTimeUpdate={(e) => {
          // Во время игры кольцо ведёт rAF напрямую в DOM; здесь обновляем состояние только
          // когда не играем (перемотка на паузе тоже шлёт timeupdate).
          if (!playing && !scrubbingRef.current && (playedRef.current || didScrubRef.current)) setCur(e.currentTarget.currentTime)
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (isFinite(d) && d > 0) setDur((prev) => prev || d)
          preparePoster(e.currentTarget)
          // A tiny seek asks WebView to decode the first frame even if it only
          // loaded metadata. It neither starts playback nor shows a progress ring.
          if (!posterDoneRef.current && !posterRetryRef.current && !playedRef.current && e.currentTarget.paused && e.currentTarget.currentTime === 0) {
            posterPositionRef.current = true
            try { e.currentTarget.currentTime = 0.001 } catch { /* data may not be seekable yet */ }
          }
        }}
        onLoadedData={(e) => preparePoster(e.currentTarget)}
        onSeeked={(e) => preparePoster(e.currentTarget)}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration
          if (isFinite(d) && d > 0) setDur(d)
        }}
        onEnded={(e) => {
          setPlaying(false)
          setExpanded(false)
          setCur(0)
          e.currentTarget.currentTime = 0
        }}
      />
      {poster?.src === src && !playing && cur <= 0 && (
        <img className="ms-video-circle-poster" src={poster.image} alt="" aria-hidden="true" />
      )}
      <svg className="ms-video-circle-ring" viewBox="0 0 200 200" aria-hidden="true">
        <circle className="track" cx="100" cy="100" r={R} />
        <circle
          ref={fillRef}
          className="fill"
          cx="100"
          cy="100"
          r={R}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
        />
      </svg>
      {/* Головка (endpoint) — в отдельном НЕповёрнутом слое, координаты в экранных осях */}
      <svg className="ms-video-circle-head" viewBox="0 0 200 200" aria-hidden="true">
        <circle className="halo" cx={handleX} cy={handleY} r={10} />
        <circle className="knob" cx={handleX} cy={handleY} r={5} />
      </svg>
      <button
        type="button"
        className={cx('ms-video-circle-btn', playing && 'playing')}
        onClick={toggle}
        aria-label={playing ? 'Пауза' : 'Воспроизвести'}
      >
        <Icon name={playing ? 'pause' : 'play'} size={26} />
      </button>
      <span ref={timeRef} className="ms-video-circle-time">{fmt(remaining)}</span>
    </div>
  )
}
