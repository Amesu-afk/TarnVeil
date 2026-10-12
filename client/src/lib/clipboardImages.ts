import type { ClipboardEvent } from 'react'

export function pasteImageAttachments(
  event: ClipboardEvent<HTMLElement>,
  onFiles: (files: File[]) => void,
  disabled = false,
) {
  if (disabled || event.defaultPrevented || !event.clipboardData) return

  // Windows screenshots may be exposed through files or through items. Prefer
  // one representation so an image present in both is attached only once.
  const files = Array.from(event.clipboardData.files || []).filter((file) => file.type.startsWith('image/'))
  if (files.length === 0) {
    for (const item of Array.from(event.clipboardData.items || [])) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file?.type.startsWith('image/')) files.push(file)
    }
  }

  if (files.length === 0) return
  event.preventDefault()
  onFiles(files)
}
