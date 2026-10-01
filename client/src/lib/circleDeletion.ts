import { videoFrame } from './videoFrame'

export interface DeletionAnimation { cancel(): void }

// A single canvas replaces hundreds of separately composited particle layers.
// Freeze both the decoded frame and the current (possibly expanding) dimensions.
export function animateCircleDeletion(bubble: HTMLElement, duration: number): DeletionAnimation | null {
  const circle = bubble.querySelector<HTMLElement>('.ms-video-circle')
  const video = circle?.querySelector('video')
  const parent = bubble.parentElement
  if (!circle || !video || !parent) return null
  const rect = circle.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  const poster = circle.querySelector<HTMLImageElement>('.ms-video-circle-poster')
  const frame = videoFrame(video, Math.min(640, rect.width * dpr))
    ?? (poster ? videoFrame(poster, Math.min(640, rect.width * dpr)) : null)
  const previous = { width: circle.style.width, height: circle.style.height, maxWidth: circle.style.maxWidth, transition: circle.style.transition, visibility: video.style.visibility }
  circle.style.transition = 'none'
  circle.style.width = `${rect.width}px`
  circle.style.height = `${rect.height}px`
  circle.style.maxWidth = 'none'
  video.pause()

  let overlay: HTMLCanvasElement | null = null
  let raf = 0
  let cancelled = false
  const animations: Animation[] = []
  const cancel = () => {
    if (cancelled) return
    cancelled = true
    cancelAnimationFrame(raf)
    animations.forEach((animation) => animation.cancel())
    overlay?.remove()
    frame?.remove()
    circle.style.width = previous.width
    circle.style.height = previous.height
    circle.style.maxWidth = previous.maxWidth
    circle.style.transition = previous.transition
    video.style.visibility = previous.visibility
  }

  // Undecoded/unsupported media still gets a cheap fade, without a particle grid.
  if (!frame) {
    animations.push(bubble.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.6, fill: 'forwards' }))
    return { cancel }
  }
  frame.className = 'ms-video-circle-frozen'
  video.after(frame)
  video.style.visibility = 'hidden'

  overlay = document.createElement('canvas')
  overlay.className = 'ms-shatter-overlay'
  overlay.setAttribute('aria-hidden', 'true')
  overlay.width = Math.ceil(rect.width * dpr)
  overlay.height = Math.ceil(rect.height * dpr)
  const parentRect = parent.getBoundingClientRect()
  // Keep the layer inside the message bounds so particles cannot introduce a
  // scrollbar and change the chat's available width in the middle of deletion.
  overlay.style.cssText = `position:absolute;left:${rect.left - parentRect.left}px;top:${rect.top - parentRect.top}px;width:${rect.width}px;height:${rect.height}px;pointer-events:none;z-index:5;`
  const context = overlay.getContext('2d')
  if (!context) {
    animations.push(bubble.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.6, fill: 'forwards' }))
    return { cancel }
  }
  parent.appendChild(overlay)
  context.scale(dpr, dpr)

  // Transparent corners prevent square fragments outside the original circle.
  const mask = frame.getContext('2d')!
  mask.globalCompositeOperation = 'destination-in'
  mask.beginPath()
  mask.arc(frame.width / 2, frame.height / 2, frame.width / 2, 0, Math.PI * 2)
  mask.fill()
  mask.globalCompositeOperation = 'source-over'

  const spread = duration * 0.48
  const flight = duration * 0.3
  const cells = 12
  const cellW = rect.width / cells
  const cellH = rect.height / cells
  const particles: { x: number; y: number; delay: number; dx: number; dy: number; angle: number }[] = []
  for (let x = 0; x < cells; x++) {
    for (let y = 0; y < cells; y++) {
      if (Math.hypot((x + 0.5) / cells - 0.5, (y + 0.5) / cells - 0.5) > 0.5) continue
      particles.push({ x, y, delay: ((x + 0.5) / cells) * spread, dx: 12 + Math.random() * 28, dy: -12 - Math.random() * 28, angle: (Math.random() - 0.5) * 1.2 })
    }
  }
  animations.push(bubble.animate(
    [{ clipPath: 'inset(0 0 0 0%)' }, { clipPath: 'inset(0 0 0 100%)' }],
    { duration: spread, easing: 'linear', fill: 'forwards' },
  ))
  const started = performance.now()
  const tick = (now: number) => {
    if (cancelled) return
    const elapsed = now - started
    context.clearRect(0, 0, rect.width, rect.height)
    if (!bubble.isConnected || elapsed >= spread + flight) {
      overlay?.remove()
      return
    }
    for (const particle of particles) {
      const t = (elapsed - particle.delay) / flight
      if (t < 0 || t >= 1) continue
      const drift = 1 - (1 - t) ** 2
      const size = 0.65 * (1 - t * 0.5)
      context.save()
      context.globalAlpha = Math.min(1, t / 0.12) * (1 - t)
      context.translate((particle.x + 0.5) * cellW + particle.dx * drift, (particle.y + 0.5) * cellH + particle.dy * drift)
      context.rotate(particle.angle * drift)
      context.drawImage(frame, particle.x * frame.width / cells, particle.y * frame.height / cells, frame.width / cells, frame.height / cells, -cellW * size / 2, -cellH * size / 2, cellW * size, cellH * size)
      context.restore()
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return { cancel }
}
