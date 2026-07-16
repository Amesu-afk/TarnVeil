// Mobile keyboards and the inline media picker both change the height of the
// message list asynchronously. A single scroll on focus is too early in some
// Android WebViews, and focus may not fire at all when the keyboard was hidden
// with the system Back button while the textarea remained focused.
//
// Keep the list pinned for the short transition window and react to the actual
// container/visual viewport resize. Repeated calls replace the previous session
// for the same list, so pointerdown + focus do not accumulate listeners.
const activeSessions = new WeakMap<HTMLElement, () => void>()

export function scrollChatBottomOnKeyboard(container: HTMLElement | null, watchMediaForMs = 1600): void {
  if (!container) return

  activeSessions.get(container)?.()

  let stopped = false
  const timers: number[] = []
  const frames = new Set<number>()
  const viewport = window.visualViewport

  const scroll = () => {
    if (stopped || !container.isConnected) return
    container.scrollTop = container.scrollHeight
  }

  const scheduleFrame = (callback: () => void) => {
    const frame = window.requestAnimationFrame(() => {
      frames.delete(frame)
      callback()
    })
    frames.add(frame)
  }

  const pinBottom = () => {
    scroll()
    scheduleFrame(() => {
      scroll()
      if (!stopped) scheduleFrame(scroll)
    })
  }

  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(pinBottom)
  const onMediaSettled = (event: Event) => {
    if (event.target instanceof HTMLImageElement || event.target instanceof HTMLVideoElement) pinBottom()
  }

  const cleanup = () => {
    if (stopped) return
    stopped = true
    timers.forEach((timer) => window.clearTimeout(timer))
    frames.forEach((frame) => window.cancelAnimationFrame(frame))
    frames.clear()
    resizeObserver?.disconnect()
    viewport?.removeEventListener('resize', pinBottom)
    viewport?.removeEventListener('scroll', pinBottom)
    window.removeEventListener('resize', pinBottom)
    container.removeEventListener('load', onMediaSettled, true)
    container.removeEventListener('error', onMediaSettled, true)
    container.removeEventListener('pointerdown', cleanup)
    container.removeEventListener('touchstart', cleanup)
    container.removeEventListener('wheel', cleanup)
    if (activeSessions.get(container) === cleanup) activeSessions.delete(container)
  }

  activeSessions.set(container, cleanup)
  resizeObserver?.observe(container)
  viewport?.addEventListener('resize', pinBottom)
  viewport?.addEventListener('scroll', pinBottom)
  window.addEventListener('resize', pinBottom)
  container.addEventListener('load', onMediaSettled, true)
  container.addEventListener('error', onMediaSettled, true)
  // A pointer/wheel gesture means the user chose to read older messages. Stop
  // the temporary pin before a late image load can pull the list back down.
  container.addEventListener('pointerdown', cleanup)
  container.addEventListener('touchstart', cleanup, { passive: true })
  container.addEventListener('wheel', cleanup, { passive: true })
  pinBottom()
  for (const delay of [80, 180, 320, 520, 850, 1200]) {
    timers.push(window.setTimeout(pinBottom, delay))
  }
  timers.push(window.setTimeout(cleanup, Math.max(1600, watchMediaForMs)))
}
