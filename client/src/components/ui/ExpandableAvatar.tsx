import { useEffect, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { fileUrl } from '../../lib/api'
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
        ? createPortal(
            <div className="avatar-viewer" role="dialog" aria-modal="true" aria-label={`Аватар ${props.name}`} onMouseDown={() => setOpen(false)}>
              <button type="button" className="avatar-viewer-close" aria-label="Закрыть" onClick={() => setOpen(false)}>
                ×
              </button>
              <img
                className="avatar-viewer-image"
                src={fileUrl(props.url)}
                alt={`Аватар ${props.name}`}
                onMouseDown={(event) => event.stopPropagation()}
              />
            </div>,
            document.body
          )
        : null}
    </>
  )
}
