import { useEffect, useRef, useState } from 'react'

// Живая дорожка громкости во время записи. Столбики тонкие и заполняют ВСЮ ширину строки
// (их число подгоняется под ширину через ResizeObserver — без фиксированной длины), а новый
// столбик добавляется раз в ~PUSH_MS: волна медленно ползёт справа (от кнопки) налево, и
// высота столбика = пик громкости за окно.

const FLOOR = 0.08 // минимальная высота (ровная дорожка в тишине)
const PUSH_MS = 105 // как часто добавляем столбик — «медленно едет»
const PITCH = 5 // шаг столбика в px: ширина 3 + промежуток 2 (см. CSS)

export default function RecordWave({
  streamRef,
  active,
}: {
  streamRef: { current: MediaStream | null }
  active: boolean
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  // 0 = ещё не записанный слот (невидим); дорожка прорисовывается по мере записи справа.
  const barsRef = useRef<number[]>(new Array(64).fill(0))
  const [levels, setLevels] = useState<number[]>(() => new Array(64).fill(0))

  // Число столбиков = сколько влезает по ширине строки (заполняем целиком, адаптивно).
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const fit = () => {
      const count = Math.max(8, Math.floor(el.clientWidth / PITCH))
      const cur = barsRef.current
      if (count === cur.length) return
      barsRef.current =
        count > cur.length ? new Array(count - cur.length).fill(0).concat(cur) : cur.slice(cur.length - count)
      setLevels(barsRef.current.slice())
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!active) return
    const stream = streamRef.current
    if (!stream) return
    const Ctor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return
    let ctx: AudioContext | null = null
    let raf = 0
    try {
      ctx = new Ctor()
      void ctx.resume().catch(() => {}) // новый контекст стартует suspended — будим
      const src = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      analyser.smoothingTimeConstant = 0.4
      src.connect(analyser)
      // Тянем граф к выходу через нулевую громкость — иначе в Chromium аналайзер с
      // MediaStreamSource порой не получает данные. Звука при gain=0 не слышно.
      const mute = ctx.createGain()
      mute.gain.value = 0
      analyser.connect(mute)
      mute.connect(ctx.destination)

      const buf = new Uint8Array(analyser.fftSize)
      let peak = FLOOR
      let last = performance.now()
      const tick = (now: number) => {
        analyser.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128
          sum += v * v
        }
        const level = Math.min(1, Math.max(FLOOR, Math.sqrt(sum / buf.length) * 3.6))
        if (level > peak) peak = level
        if (now - last >= PUSH_MS) {
          barsRef.current.push(peak)
          barsRef.current.shift()
          setLevels(barsRef.current.slice())
          peak = FLOOR
          last = now
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    } catch {
      /* нет Web Audio — дорожки не будет, запись всё равно идёт */
    }
    return () => {
      cancelAnimationFrame(raf)
      ctx?.close().catch(() => {})
    }
  }, [active, streamRef])

  return (
    <div className="ms-rec-wave" ref={wrapRef} aria-hidden="true">
      {levels.map((h, i) => (
        <span key={i} style={{ height: `${Math.round(h * 100)}%` }} />
      ))}
    </div>
  )
}
