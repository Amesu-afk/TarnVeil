import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import Modal from './ui/Modal'

const PREVIEW_SIZE = 220

interface ImageSize {
  width: number
  height: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export default function AvatarCropModal({
  file,
  onClose,
  onApply,
}: {
  file: File
  onClose: () => void
  onApply: (file: File) => void
}) {
  const [src, setSrc] = useState('')
  const [size, setSize] = useState<ImageSize | null>(null)
  const [zoom, setZoom] = useState(1)
  const [position, setPosition] = useState({ x: 50, y: 50 })
  const [processing, setProcessing] = useState(false)
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<{ x: number; y: number; positionX: number; positionY: number } | null>(null)

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file)
    setSrc(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])

  const cropSide = size ? Math.min(size.width, size.height) / zoom : 1
  const sourceX = size ? ((size.width - cropSide) * position.x) / 100 : 0
  const sourceY = size ? ((size.height - cropSide) * position.y) / 100 : 0
  const previewScale = PREVIEW_SIZE / cropSide

  function movePointer(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || !size) return
    const overflowX = (size.width - cropSide) * previewScale
    const overflowY = (size.height - cropSide) * previewScale
    setPosition({
      x: overflowX ? clamp(drag.positionX - ((e.clientX - drag.x) / overflowX) * 100, 0, 100) : 50,
      y: overflowY ? clamp(drag.positionY - ((e.clientY - drag.y) / overflowY) * 100, 0, 100) : 50,
    })
  }

  async function applyCrop() {
    const image = imageRef.current
    if (!image || !size || processing) return
    setProcessing(true)
    try {
      // Размер по исходнику (до 1024): аватар смотрят на весь экран с зумом,
      // жёсткие 512 мылили картинку; выше исходного не растягиваем — пустые байты.
      const outputSide = Math.round(clamp(cropSide, 512, 1024))
      const canvas = document.createElement('canvas')
      canvas.width = outputSide
      canvas.height = outputSide
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Не удалось подготовить изображение')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, sourceX, sourceY, cropSide, cropSide, 0, 0, outputSide, outputSide)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92))
      if (!blob) throw new Error('Не удалось подготовить изображение')
      onApply(new File([blob], 'avatar.webp', { type: 'image/webp' }))
    } finally {
      setProcessing(false)
    }
  }

  return (
    <Modal title="Подгонка аватара" onClose={onClose} width={380} className="avatar-crop-modal">
      <div className="avatar-crop-body">
        <div
          className="avatar-crop-preview"
          aria-label="Предпросмотр аватара"
          onPointerDown={(e) => {
            dragRef.current = { x: e.clientX, y: e.clientY, positionX: position.x, positionY: position.y }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={movePointer}
          onPointerUp={(e) => {
            dragRef.current = null
            e.currentTarget.releasePointerCapture(e.pointerId)
          }}
          onPointerCancel={() => {
            dragRef.current = null
          }}
        >
          {src && (
            <img
              ref={imageRef}
              src={src}
              alt=""
              draggable={false}
              onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              style={
                size
                  ? {
                      width: size.width * previewScale,
                      height: size.height * previewScale,
                      left: -sourceX * previewScale,
                      top: -sourceY * previewScale,
                    }
                  : undefined
              }
            />
          )}
          <span className="avatar-crop-ring" aria-hidden="true" />
        </div>

        <p className="avatar-crop-hint">Перетаскивайте фотографию и настройте масштаб.</p>

        <label className="avatar-crop-control">
          <span>Масштаб</span>
          <input
            type="range"
            min="1"
            max="3"
            step="0.05"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
        </label>

        <div className="avatar-crop-actions">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => {
              setZoom(1)
              setPosition({ x: 50, y: 50 })
            }}
          >
            Сбросить
          </button>
          <button type="button" className="primary small" disabled={!size || processing} onClick={applyCrop}>
            {processing ? 'Подготовка…' : 'Применить'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
