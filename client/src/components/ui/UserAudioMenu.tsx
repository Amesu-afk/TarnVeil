import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { cx } from '../../lib/ui'
import { useVoiceCtx } from '../../app/VoiceProvider'
import { maxUserVolume } from '../../lib/audio/audioTuning'
import { isMobileAudioPath } from '../../lib/platform/mobileAudio'
import './useraudio.css'

// Контекстное меню участника голоса/звонка: личная громкость (0–200%) и «заглушить для меня»
// (локальный мьют — не слышно только нам, на других участников не влияет).
// Открывается правым кликом по участнику (или кнопкой ⋯ в пространственной комнате),
// позиционируется фиксированно по координатам клика с прижатием к краям окна.
export interface UserAudioMenuState {
  username: string // ключ громкости/мьюта (username участника)
  name: string // отображаемое имя
  x: number
  y: number
  volumeOnly?: boolean
}

export default function UserAudioMenu({ menu, onClose }: { menu: UserAudioMenuState; onClose: () => void }) {
  const v = useVoiceCtx()
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: menu.x, y: menu.y })

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ref.current?.querySelector('input')?.focus({ preventScroll: true })
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [])

  // Прижимаем меню к краям окна, чтобы у правого/нижнего края не обрезалось
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)),
    })
  }, [menu])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const muted = v.mutedUsers.has(menu.username)
  // Выше ста процентов усиливает Web Audio, а на мобильном пути его нет: там звук
  // идёт прямо в <audio>, у которого потолок громкости ровно единица.
  const ceiling = maxUserVolume(!isMobileAudioPath()) * 100
  const vol = Math.round((v.volumes[menu.username] ?? 1) * 100)

  return (
    <>
      <div
        className="uam-backdrop"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      {/* stopPropagation на pointerdown — чтобы клики по меню не утекали в сцену
          (в пространственной комнате pointerdown по полу перетаскивает аватар) */}
      <div className="uam" role="dialog" aria-label={`Звук ${menu.name}`} ref={ref} style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="uam-name">{menu.name}</div>
        <div className={cx('uam-vol', muted && 'off')}>
          <Icon name="speaker" size={16} />
          <input
            type="range"
            aria-label={`Громкость ${menu.name}`}
            min={0}
            max={ceiling}
            step={5}
            value={Math.min(vol, ceiling)}
            onChange={(e) => v.setUserVolume(menu.username, Number(e.target.value) / 100)}
          />
          <b className={cx(vol > 100 && 'uam-boost')}>{vol}%</b>
        </div>
        {!menu.volumeOnly && (
          <button type="button" className={cx('uam-mute', muted && 'on')} onClick={() => v.setUserMuted(menu.username, !muted)}>
            <Icon name="deafen" size={16} />
            {muted ? 'Включить звук' : 'Заглушить для меня'}
          </button>
        )}
      </div>
    </>
  )
}
