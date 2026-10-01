// A static image also renders in Android WebView while its paused video surface
// has not painted yet. Crop exactly as the circular player's object-fit: cover.
export function videoFrame(source: HTMLVideoElement | HTMLImageElement, size = 320): HTMLCanvasElement | null {
  const video = source instanceof HTMLVideoElement
  const width = video ? source.videoWidth : source.naturalWidth
  const height = video ? source.videoHeight : source.naturalHeight
  if (!width || !height || (video && source.readyState < 2)) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.max(1, Math.round(size))
  const context = canvas.getContext('2d')
  if (!context) return null
  const side = Math.min(width, height)
  try {
    context.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
    return canvas
  } catch {
    return null
  }
}

export function videoPoster(video: HTMLVideoElement): string | null {
  try { return videoFrame(video)?.toDataURL('image/jpeg', 0.82) ?? null } catch { return null }
}
