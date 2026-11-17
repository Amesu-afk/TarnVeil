import { useEffect, useState, type HTMLAttributeReferrerPolicy, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'

export default function ChatImage({
  src,
  alt = 'Изображение',
  className,
  referrerPolicy,
  onError
}: {
  src: string
  alt?: string
  className?: string
  referrerPolicy?: HTMLAttributeReferrerPolicy
  onError?: () => void
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  function openViewer(event: MouseEvent<HTMLImageElement>) {
    event.stopPropagation()
    setOpen(true)
  }

  return (
    <>
      <img src={src} alt={alt} loading="lazy" className={className} referrerPolicy={referrerPolicy} onClick={openViewer} onError={onError} />
      {open
        ? createPortal(
            <div
              className="avatar-viewer chat-image-viewer"
              role="dialog"
              aria-modal="true"
              aria-label="Просмотр изображения"
              onMouseDown={() => setOpen(false)}
            >
              <button type="button" className="avatar-viewer-close" aria-label="Закрыть" onClick={() => setOpen(false)}>
                ×
              </button>
              <img
                className="avatar-viewer-image chat-image-viewer-image"
                src={src}
                alt={alt}
                referrerPolicy={referrerPolicy}
                onMouseDown={(event) => event.stopPropagation()}
              />
            </div>,
            document.body
          )
        : null}
    </>
  )
}
