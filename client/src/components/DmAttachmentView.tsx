import { useEffect, useState } from 'react'
import ChatImage from './ui/ChatImage'
import VoiceMessage from './VoiceMessage'
import VideoCircle from './VideoCircle'
import { isVideoCircle } from '../lib/videoCircle'
import { Icon } from './ui/Icon'
import { fileUrl } from '../lib/net/api'
import { decryptFile } from '../lib/crypto/e2ee'
import { downloadFile } from '../lib/download'

// Рендер вложения личного сообщения. Если у сообщения есть fileKey — файл зашифрован
// (см. lib/e2ee encryptFile): вместо прямой ссылки на сервер сами качаем шифротекст,
// расшифровываем и показываем blob-URL. Без fileKey — обычная прямая ссылка
// (старые сообщения / переписка без E2EE).
export default function DmAttachmentView({
  url,
  fileKey,
  mimeType,
  name,
}: {
  url: string
  fileKey: string | null | undefined
  mimeType: string
  name: string
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!fileKey) return
    let cancelled = false
    let created: string | null = null
    setBlobUrl(null)
    setFailed(false)
    void (async () => {
      try {
        const res = await fetch(fileUrl(url))
        const buf = await res.arrayBuffer()
        const blob = await decryptFile(buf, fileKey, mimeType)
        if (cancelled) return
        created = URL.createObjectURL(blob)
        setBlobUrl(created)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [url, fileKey, mimeType])

  if (fileKey && failed) return <span className="ms-attach-err">Не удалось расшифровать вложение</span>
  if (fileKey && !blobUrl) return <span className="ms-attach-load">Расшифровка…</span>

  const displayUrl = fileKey ? blobUrl! : fileUrl(url)
  const fileName = name.trim() || 'файл'
  if (mimeType.startsWith('image')) {
    return <ChatImage src={displayUrl} alt={name || 'Изображение'} />
  }
  if (mimeType.startsWith('audio')) {
    return <VoiceMessage src={displayUrl} />
  }
  if (mimeType.startsWith('video')) {
    if (isVideoCircle(name, mimeType)) return <VideoCircle src={displayUrl} />
    return <video className="ms-video" src={displayUrl} controls playsInline preload="metadata" />
  }
  return (
    <a
      className="ms-file"
      href={displayUrl}
      download={fileName}
      target="_blank"
      rel="noreferrer"
      title={`Скачать ${fileName}`}
      // Скачиваем сами: ссылка на чужой origin (dev-клиент и файлы на разных портах)
      // потеряла бы имя файла, а blob-ссылка расшифрованного вложения открылась бы
      // вкладкой вместо загрузки.
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void downloadFile(displayUrl, fileName)
      }}
      onMouseUp={(event) => event.stopPropagation()}
    >
      <Icon name="download" size={16} /> {fileName}
    </a>
  )
}
