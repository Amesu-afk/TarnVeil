import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Icon } from '../ui/Icon'
import { pasteImageAttachments } from '../../lib/clipboardImages'

function containsFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types || []).includes('Files')
}

export default function ChatFileDropZone({
  children,
  className,
  disabled = false,
  onFiles,
  onPasteFiles = onFiles,
}: {
  children: ReactNode
  className?: string
  disabled?: boolean
  onFiles: (files: File[]) => void
  onPasteFiles?: (files: File[]) => void
}) {
  const [active, setActive] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    if (!disabled) return
    dragDepth.current = 0
    setActive(false)
  }, [disabled])

  function keepFileDropInside(event: DragEvent<HTMLDivElement>): boolean {
    if (!containsFiles(event)) return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  function onDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!keepFileDropInside(event) || disabled) return
    dragDepth.current += 1
    setActive(true)
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!keepFileDropInside(event)) return
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!keepFileDropInside(event) || disabled) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setActive(false)
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!keepFileDropInside(event)) return
    dragDepth.current = 0
    setActive(false)
    if (disabled) return
    const files = Array.from(event.dataTransfer.files || [])
    if (files.length > 0) onFiles(files)
  }

  return (
    <div
      className={className}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onPaste={(event) => {
        if (event.target instanceof HTMLInputElement) return
        pasteImageAttachments(event, onPasteFiles, disabled)
      }}
    >
      {children}
      {active && (
        <div className="ms-file-drop" aria-hidden="true">
          <span className="ms-file-drop-plus"><Icon name="plus" size={38} /></span>
          <strong>Отпустите, чтобы прикрепить</strong>
        </div>
      )}
    </div>
  )
}
