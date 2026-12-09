import type { Dispatch, SetStateAction } from 'react'
import MediaPicker, { type MediaTab } from '../MediaPicker'

// Пикер медиа над композером (эмодзи/гифки/стикеры): общая обёртка для лички
// и группы. При редактировании сообщения доступны только эмодзи — как
// по картинкам, так и по вкладкам: медиа в правку не вставляются.
export default function ComposerMediaPicker({
  tab,
  editing,
  onTabChange,
  onPickEmoji,
  onPickGif,
  onClose
}: {
  tab: MediaTab | null
  editing: boolean
  onTabChange: Dispatch<SetStateAction<MediaTab | null>>
  onPickEmoji: (emoji: string) => void
  onPickGif: (gif: { url: string }) => void
  onClose: () => void
}) {
  if (!tab) return null
  return (
    <MediaPicker
      tab={editing ? 'emoji' : tab}
      onTabChange={onTabChange}
      mediaEnabled={!editing}
      onPickEmoji={onPickEmoji}
      onPickGif={onPickGif}
      onClose={onClose}
    />
  )
}
