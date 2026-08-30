// «Кружок» — круглое видеосообщение. Обычное видео и кружок отличаются только по имени
// файла: голосовые так же опознаются по типу, а у видео тип один и тот же (video/webm),
// поэтому маркер кладём в имя при записи (DmPage → onCircleStop) и читаем при рендере.
export const VIDEO_CIRCLE_NAME = 'Видеосообщение'

export function isVideoCircle(name: string | null | undefined, mimeType: string | null | undefined): boolean {
  if (!mimeType || !mimeType.startsWith('video')) return false
  return (name || '').startsWith(VIDEO_CIRCLE_NAME)
}
