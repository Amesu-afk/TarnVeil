import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { loadLinkPreview, type LinkPreviewMeta } from '../../lib/net/linkPreviewLoader'
import ChatImage from '../ui/ChatImage'
import { Icon } from '../ui/Icon'
import { useLanguage } from '../../i18n/LanguageProvider'

type PreviewMeta = LinkPreviewMeta

function keepInside(event: MouseEvent) {
  event.stopPropagation()
}

function PreviewVideo({ meta, onError }: { meta: PreviewMeta; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [playing, setPlaying] = useState(false)

  // Without a poster the browser can paint the first frame as a preview.
  return (
    <span className="lp-media">
      <video
        ref={videoRef}
        className="lp-video"
        src={meta.video}
        poster={meta.image}
        controls={started}
        playsInline
        preload={meta.image ? 'none' : 'metadata'}
        onPlay={() => { setStarted(true); setPlaying(true) }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={onError}
      />
      {!playing && (
        <button
          type="button"
          className="lp-play"
          aria-label="Воспроизвести видео"
          onClick={() => { void videoRef.current?.play().catch(onError) }}
        >
          <Icon name="play" size={28} />
        </button>
      )}
    </span>
  )
}

function PreviewEmbed({ src, meta, onImageError }: { src: string; meta: PreviewMeta; onImageError: () => void }) {
  const [started, setStarted] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [ratio, setRatio] = useState(16 / 9)
  const { language } = useLanguage()
  return (
    <span className="lp-media lp-embed-media" style={{ aspectRatio: String(ratio) }}>
      {started ? (
        <iframe
          className="lp-embed"
          src={src}
          title={meta.title || (language === 'en' ? 'Reddit video' : 'Видео Reddit')}
          sandbox="allow-scripts allow-same-origin allow-popups"
          allow="autoplay; fullscreen; picture-in-picture"
          referrerPolicy="no-referrer"
        />
      ) : (
        <>
          {!previewFailed && meta.video ? (
            <video
              className="lp-embed-poster"
              src={meta.video}
              muted
              playsInline
              preload="metadata"
              aria-hidden="true"
              onError={() => setPreviewFailed(true)}
              onLoadedMetadata={event => {
                const { videoWidth, videoHeight } = event.currentTarget
                if (videoWidth > 0 && videoHeight > 0) setRatio(videoWidth / videoHeight)
              }}
            />
          ) : meta.image ? (
            <img className="lp-embed-poster" src={meta.image} alt="" referrerPolicy="no-referrer" onError={onImageError} onLoad={event => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              if (naturalWidth > 0 && naturalHeight > 0) setRatio(naturalWidth / naturalHeight)
            }} />
          ) : null}
          <button type="button" className="lp-play" aria-label={language === 'en' ? 'Play video' : 'Воспроизвести видео'} onClick={() => setStarted(true)}>
            <Icon name="play" size={28} />
          </button>
        </>
      )}
    </span>
  )
}

export default function LinkPreview({ url, token }: { url: string; token?: string | null }) {
  const { language } = useLanguage()
  const [meta, setMeta] = useState<PreviewMeta | null>(null)
  const [failedImage, setFailedImage] = useState(false)
  const [failedVideo, setFailedVideo] = useState(false)

  useEffect(() => {
    setMeta(null)
    setFailedImage(false)
    setFailedVideo(false)
    if (!token) return
    let active = true
    const controller = new AbortController()
    void loadLinkPreview(url, token, controller.signal)
      .then((data: PreviewMeta) => { if (active) setMeta(data) })
      .catch(() => {})
    return () => { active = false; controller.abort() }
  }, [url, token])

  const hasText = !!(meta?.title || meta?.description)
  const image = !failedImage && meta?.image
  const video = !failedVideo && meta?.video
  // API/cache metadata cannot introduce arbitrary iframes.
  const embed = meta?.embed && /^https:\/\/www\.redditmedia\.com\/mediaembed\/[a-z0-9]+$/i.test(meta.embed) ? meta.embed : undefined
  if (!meta || (!hasText && !image && !video && !embed)) return null
  const thumbnail = hasText && image && !video && !embed && meta.imageLayout === 'thumbnail'

  return (
    <span
      className={`lp-card${hasText ? '' : ' lp-media-only'}${thumbnail ? ' lp-thumbnail' : ''}`}
      data-i18n-skip
      onClick={keepInside}
      onDoubleClick={keepInside}
      onMouseUp={keepInside}
    >
      {hasText && (
        <span className="lp-content">
          {meta.site && <span className="lp-site">{meta.site}</span>}
          {meta.title && <a className="lp-title" href={url} target="_blank" rel="noreferrer noopener">{meta.title}</a>}
          {meta.description && <span className="lp-desc">{meta.description}</span>}
          {meta.unavailable && !image && !video && !embed && (
            <span className="lp-desc">
              {meta.unavailable === 'restricted'
                ? language === 'en' ? 'This site limits previews. Open the link to view the page.' : 'Сайт ограничил предпросмотр. Откройте ссылку, чтобы посмотреть страницу.'
                : language === 'en' ? 'This site did not provide a preview image.' : 'Сайт не предоставил изображение для предпросмотра.'}
            </span>
          )}
        </span>
      )}
      {embed ? (
        <PreviewEmbed key={embed} src={embed} meta={{ ...meta, image: image || undefined }} onImageError={() => setFailedImage(true)} />
      ) : video ? (
        <PreviewVideo key={video} meta={meta} onError={() => setFailedVideo(true)} />
      ) : image ? (
        <span className="lp-media">
          <ChatImage
            src={image}
            alt={meta.title || 'Изображение по ссылке'}
            className="lp-image"
            referrerPolicy="no-referrer"
            onError={() => setFailedImage(true)}
          />
          <span className="lp-zoom" aria-hidden="true"><Icon name="search" size={18} /></span>
        </span>
      ) : null}
    </span>
  )
}
