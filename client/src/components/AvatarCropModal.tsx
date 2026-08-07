import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import Modal from './ui/Modal'
import { cx } from '../lib/ui'

export type ImageCropMode = 'avatar' | 'banner'
export type ImageFitMode = 'contain' | 'cover' | 'stretch'

interface ImageSize {
  width: number
  height: number
}

interface Position {
  x: number
  y: number
}

export interface ImagePlacement {
  frameWidth: number
  frameHeight: number
  renderedWidth: number
  renderedHeight: number
  left: number
  top: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/**
 * Returns image placement in aspect-ratio units. This keeps the same crop in
 * the responsive preview and in the exported canvas.
 */
export function getImagePlacement(
  size: ImageSize,
  mode: ImageCropMode,
  fit: ImageFitMode,
  zoom: number,
  position: Position,
): ImagePlacement {
  const frameWidth = mode === 'banner' ? 3 : 1
  const frameHeight = 1
  const effectiveFit = mode === 'avatar' ? 'cover' : fit
  if (effectiveFit === 'stretch') {
    return {
      frameWidth,
      frameHeight,
      renderedWidth: frameWidth,
      renderedHeight: frameHeight,
      left: 0,
      top: 0,
    }
  }
  const baseScale =
    effectiveFit === 'contain'
      ? Math.min(frameWidth / size.width, frameHeight / size.height)
      : Math.max(frameWidth / size.width, frameHeight / size.height)
  const scale = baseScale * zoom
  const renderedWidth = size.width * scale
  const renderedHeight = size.height * scale
  const overflowX = Math.max(0, renderedWidth - frameWidth)
  const overflowY = Math.max(0, renderedHeight - frameHeight)

  return {
    frameWidth,
    frameHeight,
    renderedWidth,
    renderedHeight,
    left: overflowX > 0 ? -(overflowX * position.x) / 100 : (frameWidth - renderedWidth) / 2,
    top: overflowY > 0 ? -(overflowY * position.y) / 100 : (frameHeight - renderedHeight) / 2,
  }
}

function drawCoverBackdrop(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  width: number,
  height: number,
) {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * 1.14
  const drawWidth = image.naturalWidth * scale
  const drawHeight = image.naturalHeight * scale

  ctx.save()
  ctx.filter = 'blur(28px) saturate(0.9)'
  ctx.globalAlpha = 0.72
  ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight)
  ctx.restore()
  ctx.fillStyle = 'rgba(7, 8, 13, 0.2)'
  ctx.fillRect(0, 0, width, height)
}

export default function AvatarCropModal({
  file,
  onClose,
  onApply,
  mode = 'avatar',
  initialFit,
}: {
  file: File
  onClose: () => void
  onApply: (file: File, fit?: ImageFitMode) => void
  mode?: ImageCropMode
  initialFit?: ImageFitMode
}) {
  const [src, setSrc] = useState('')
  const [size, setSize] = useState<ImageSize | null>(null)
  const [zoom, setZoom] = useState(1)
  const [position, setPosition] = useState<Position>({ x: 50, y: 50 })
  const [fit, setFit] = useState<ImageFitMode>(mode === 'banner' ? initialFit || 'contain' : 'cover')
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<{ x: number; y: number; positionX: number; positionY: number } | null>(null)

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file)
    setSrc(objectUrl)
    setSize(null)
    setZoom(1)
    setPosition({ x: 50, y: 50 })
    setFit(mode === 'banner' ? initialFit || 'contain' : 'cover')
    setError('')
    return () => URL.revokeObjectURL(objectUrl)
  }, [file, initialFit, mode])

  const placement = size ? getImagePlacement(size, mode, fit, zoom, position) : null
  const isBanner = mode === 'banner'

  function movePointer(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || !placement) return
    const bounds = e.currentTarget.getBoundingClientRect()
    const overflowX =
      Math.max(0, placement.renderedWidth - placement.frameWidth) * (bounds.width / placement.frameWidth)
    const overflowY =
      Math.max(0, placement.renderedHeight - placement.frameHeight) * (bounds.height / placement.frameHeight)

    setPosition({
      x: overflowX ? clamp(drag.positionX - ((e.clientX - drag.x) / overflowX) * 100, 0, 100) : 50,
      y: overflowY ? clamp(drag.positionY - ((e.clientY - drag.y) / overflowY) * 100, 0, 100) : 50,
    })
  }

  function moveWithKeyboard(e: ReactKeyboardEvent<HTMLDivElement>) {
    const delta = e.shiftKey ? 10 : 3
    let next: Position | null = null
    if (e.key === 'ArrowLeft') next = { ...position, x: clamp(position.x - delta, 0, 100) }
    if (e.key === 'ArrowRight') next = { ...position, x: clamp(position.x + delta, 0, 100) }
    if (e.key === 'ArrowUp') next = { ...position, y: clamp(position.y - delta, 0, 100) }
    if (e.key === 'ArrowDown') next = { ...position, y: clamp(position.y + delta, 0, 100) }
    if (!next) return
    e.preventDefault()
    setPosition(next)
  }

  function reset() {
    setZoom(1)
    setPosition({ x: 50, y: 50 })
  }

  function selectFit(next: ImageFitMode) {
    setFit(next)
    setZoom(1)
    setPosition({ x: 50, y: 50 })
  }

  async function applyCrop() {
    const image = imageRef.current
    if (!image || !size || !placement || processing) return
    setProcessing(true)
    setError('')

    try {
      const outputWidth = isBanner
        ? 1200
        : Math.round(clamp(Math.min(size.width, size.height) / zoom, 512, 1024))
      const outputHeight = isBanner ? 400 : outputWidth
      const canvas = document.createElement('canvas')
      canvas.width = outputWidth
      canvas.height = outputHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Не удалось подготовить изображение')

      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      if (isBanner) drawCoverBackdrop(ctx, image, outputWidth, outputHeight)

      const scaleX = outputWidth / placement.frameWidth
      const scaleY = outputHeight / placement.frameHeight
      ctx.drawImage(
        image,
        placement.left * scaleX,
        placement.top * scaleY,
        placement.renderedWidth * scaleX,
        placement.renderedHeight * scaleY,
      )

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92))
      if (!blob) throw new Error('Не удалось подготовить изображение')
      onApply(
        new File([blob], isBanner ? 'community-cover.webp' : 'avatar.webp', { type: 'image/webp' }),
        isBanner ? fit : undefined,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать изображение')
    } finally {
      setProcessing(false)
    }
  }

  return (
    <Modal
      title={isBanner ? 'Настройка обложки' : 'Подгонка аватара'}
      onClose={onClose}
      width={isBanner ? 620 : 380}
      className={cx('avatar-crop-modal', isBanner && 'banner')}
      // Это окно всегда открывают ИЗ другого окна — из настроек либо из настроек
      // сообщества, — и оно обязано быть выше него. Оверлей настроек поднят до 220
      // (чтобы не уходить под экран звонка), а базовая модалка стоит на 100: без
      // отдельного класса кнопка «Применить и загрузить» оказывается под настройками
      // и клик по ней уходит в кнопку под низом. Аватар при этом просто не ставится,
      // и никакой ошибки не показывается — молчаливая поломка.
      overlayClassName="avatar-crop-overlay"
      portal
    >
      <div className="avatar-crop-body">
        {isBanner && (
          <div className="avatar-crop-fit" role="group" aria-label="Способ размещения изображения">
            <button
              type="button"
              className={cx(fit === 'contain' && 'active')}
              aria-pressed={fit === 'contain'}
              onClick={() => selectFit('contain')}
            >
              Целиком
              <small>Без обрезания</small>
            </button>
            <button
              type="button"
              className={cx(fit === 'cover' && 'active')}
              aria-pressed={fit === 'cover'}
              onClick={() => selectFit('cover')}
            >
              Заполнить
              <small>На всю область</small>
            </button>
            <button
              type="button"
              className={cx(fit === 'stretch' && 'active')}
              aria-pressed={fit === 'stretch'}
              onClick={() => selectFit('stretch')}
            >
              Растянуть
              <small>Без обрезания и полей</small>
            </button>
          </div>
        )}

        <div className="avatar-crop-stage">
          <span className="avatar-crop-result-label">Так будет выглядеть</span>
          <div
            className={cx('avatar-crop-preview', isBanner && 'banner')}
            aria-label={isBanner ? 'Предпросмотр обложки сообщества' : 'Предпросмотр аватара'}
            role="application"
            tabIndex={0}
            onKeyDown={moveWithKeyboard}
            onPointerDown={(e) => {
              dragRef.current = { x: e.clientX, y: e.clientY, positionX: position.x, positionY: position.y }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={movePointer}
            onPointerUp={(e) => {
              dragRef.current = null
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
            }}
            onPointerCancel={() => {
              dragRef.current = null
            }}
          >
            {isBanner && src && (
              <span
                className="avatar-crop-backdrop"
                aria-hidden="true"
                style={{ backgroundImage: `url(${src})` }}
              />
            )}
            {src && (
              <img
                ref={imageRef}
                src={src}
                alt=""
                draggable={false}
                onLoad={(e) =>
                  setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
                }
                style={
                  placement
                    ? {
                        width: `${(placement.renderedWidth / placement.frameWidth) * 100}%`,
                        height: `${(placement.renderedHeight / placement.frameHeight) * 100}%`,
                        left: `${(placement.left / placement.frameWidth) * 100}%`,
                        top: `${(placement.top / placement.frameHeight) * 100}%`,
                      }
                    : undefined
                }
              />
            )}
            <span className="avatar-crop-ring" aria-hidden="true" />
            {isBanner && <span className="avatar-crop-grid" aria-hidden="true" />}
          </div>
        </div>

        <p className="avatar-crop-hint">
          {fit === 'stretch' && isBanner
            ? 'Изображение целиком растянется по ширине и высоте обложки.'
            : 'Перетаскивайте изображение мышкой или пальцем. Стрелки на клавиатуре тоже работают.'}
        </p>

        <label className="avatar-crop-control">
          <span>Масштаб</span>
          <input
            type="range"
            min="1"
            max="3"
            step="0.05"
            value={zoom}
            disabled={fit === 'stretch' && isBanner}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <output>{Math.round(zoom * 100)}%</output>
        </label>

        {error && <div className="avatar-crop-error">{error}</div>}

        <div className="avatar-crop-actions">
          <button type="button" className="ghost-btn" onClick={reset}>
            Сбросить
          </button>
          <button type="button" className="primary small" disabled={!size || processing} onClick={applyCrop}>
            {processing ? 'Подготовка…' : 'Применить и загрузить'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
