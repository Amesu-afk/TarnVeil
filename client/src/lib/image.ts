// Уменьшаем картинку в браузере перед загрузкой: телефонное фото на несколько МБ
// превращается в несколько сотен КБ — быстрее и заливается, и потом грузится у всех.
// Трогаем JPEG/PNG/WebP; GIF (анимация), SVG и прочее отдаём как есть.
export async function downscaleImage(file: File, maxDim = 1600, quality = 0.82): Promise<File> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return file
  if (typeof createImageBitmap !== 'function') return file
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = bitmap
    const scale = Math.min(1, maxDim / Math.max(width, height))
    // Уже небольшая и лёгкая — не трогаем
    if (scale === 1 && file.size <= 1024 * 1024) {
      bitmap.close?.()
      return file
    }
    const w = Math.round(width * scale)
    const h = Math.round(height * scale)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close?.()
      return file
    }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close?.()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, quality))
    // Если не стало меньше (бывает с PNG) — оставляем оригинал
    if (!blob || blob.size >= file.size) return file
    return new File([blob], file.name, { type: file.type })
  } catch {
    return file // любая ошибка — заливаем оригинал
  }
}
