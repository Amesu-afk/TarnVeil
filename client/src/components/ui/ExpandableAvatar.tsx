import { useEffect, useRef, useState, type ComponentProps, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { fileUrl } from '../../lib/net/api'
import Avatar from './Avatar'

type Props = ComponentProps<typeof Avatar>

export default function ExpandableAvatar(props: Props) {
  const [open, setOpen] = useState(false)
  const canOpen = Boolean(props.url)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  return (
    <>
      {canOpen ? (
        <button
          type="button"
          className="expandable-avatar-button"
          aria-label="Посмотреть аватар крупным планом"
          title="Открыть аватар"
          onClick={() => setOpen(true)}
        >
          <Avatar {...props} />
        </button>
      ) : (
        <Avatar {...props} />
      )}

      {open && props.url
        ? createPortal(<AvatarViewer name={props.name || '?'} url={props.url} onClose={() => setOpen(false)} />, document.body)
        : null}
    </>
  )
}

const MAX_SCALE = 5
const DOUBLE_TAP_SCALE = 2.5

// Просмотрщик с зумом: колёсико и двойной клик/тап приближают, щипок двумя
// пальцами — на тачах, приближённую картинку можно таскать. Трансформация
// хранится в ref и пишется в style напрямую, чтобы жесты не дёргали React.
function AvatarViewer({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const view = useRef({ scale: 1, x: 0, y: 0 })
  const pointers = useRef(new Map<number, { x: number; y: number; startX: number; startY: number }>())
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null)

  const apply = (animate = false) => {
    const img = imgRef.current
    if (!img) return
    const v = view.current
    img.style.transition = animate ? 'transform 0.18s ease' : ''
    img.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`
    img.style.cursor = v.scale > 1 ? 'grab' : 'zoom-in'
  }

  // Не даём картинке уехать дальше, чем её увеличенный край до исходного положения
  const clampView = () => {
    const img = imgRef.current
    const v = view.current
    if (!img) return
    v.scale = Math.min(MAX_SCALE, Math.max(1, v.scale))
    const maxX = ((v.scale - 1) * img.offsetWidth) / 2
    const maxY = ((v.scale - 1) * img.offsetHeight) / 2
    v.x = Math.min(maxX, Math.max(-maxX, v.x))
    v.y = Math.min(maxY, Math.max(-maxY, v.y))
  }

  // Меняет масштаб так, чтобы точка (clientX, clientY) осталась на месте
  const zoomAt = (clientX: number, clientY: number, nextScale: number, animate = false) => {
    const img = imgRef.current
    if (!img) return
    const v = view.current
    const rect = img.getBoundingClientRect()
    const k = Math.min(MAX_SCALE, Math.max(1, nextScale)) / v.scale
    v.x += (clientX - (rect.left + rect.width / 2)) * (1 - k)
    v.y += (clientY - (rect.top + rect.height / 2)) * (1 - k)
    v.scale *= k
    clampView()
    apply(animate)
  }

  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    // Через addEventListener, а не onWheel: нужен passive: false ради preventDefault
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      zoomAt(event.clientX, event.clientY, view.current.scale * Math.exp(-event.deltaY * 0.0022))
    }
    overlay.addEventListener('wheel', onWheel, { passive: false })
    return () => overlay.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
    })
    if (pointers.current.size > 1) lastTap.current = null
    if (view.current.scale > 1 && imgRef.current) imgRef.current.style.cursor = 'grabbing'
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const pts = pointers.current
    const prev = pts.get(event.pointerId)
    if (!prev) return
    const v = view.current
    if (pts.size === 2) {
      let other: { x: number; y: number } | undefined
      for (const [id, point] of pts) if (id !== event.pointerId) other = point
      if (other) {
        const prevDist = Math.hypot(prev.x - other.x, prev.y - other.y)
        const nextDist = Math.hypot(event.clientX - other.x, event.clientY - other.y)
        // Середина щипка сдвинулась на половину движения пальца — тянем картинку за ней
        v.x += (event.clientX - prev.x) / 2
        v.y += (event.clientY - prev.y) / 2
        zoomAt(
          (event.clientX + other.x) / 2,
          (event.clientY + other.y) / 2,
          prevDist > 0 ? v.scale * (nextDist / prevDist) : v.scale
        )
      }
    } else if (pts.size === 1 && v.scale > 1) {
      v.x += event.clientX - prev.x
      v.y += event.clientY - prev.y
      clampView()
      apply()
    }
    prev.x = event.clientX
    prev.y = event.clientY
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLImageElement>) => {
    const point = pointers.current.get(event.pointerId)
    pointers.current.delete(event.pointerId)
    if (imgRef.current) imgRef.current.style.cursor = view.current.scale > 1 ? 'grab' : 'zoom-in'
    if (!point || pointers.current.size > 0) return
    if (Math.hypot(event.clientX - point.startX, event.clientY - point.startY) >= 8) return
    const now = Date.now()
    const prevTap = lastTap.current
    lastTap.current = { time: now, x: event.clientX, y: event.clientY }
    // Двойной тап/клик: приблизить к точке или вернуть как было
    if (prevTap && now - prevTap.time < 300 && Math.hypot(event.clientX - prevTap.x, event.clientY - prevTap.y) < 32) {
      lastTap.current = null
      if (view.current.scale > 1) {
        view.current = { scale: 1, x: 0, y: 0 }
        apply(true)
      } else {
        zoomAt(event.clientX, event.clientY, DOUBLE_TAP_SCALE, true)
      }
    }
  }

  const onPointerCancel = (event: ReactPointerEvent<HTMLImageElement>) => {
    pointers.current.delete(event.pointerId)
    if (imgRef.current) imgRef.current.style.cursor = view.current.scale > 1 ? 'grab' : 'zoom-in'
  }

  return (
    <div
      ref={overlayRef}
      className="avatar-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`Аватар ${name}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && pointers.current.size === 0) onClose()
      }}
    >
      <button type="button" className="avatar-viewer-close" aria-label="Закрыть" onClick={onClose}>
        ×
      </button>
      <img
        ref={imgRef}
        className="avatar-viewer-image"
        src={fileUrl(url)}
        alt={`Аватар ${name}`}
        draggable={false}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      />
    </div>
  )
}
