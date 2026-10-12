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

  return (
    <span className="lp-media">
      <video
        ref={videoRef}
        className="lp-video"
        src={meta.video}
        poster={meta.image}
        controls={started}
        playsInline
        preload="none"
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
  if (!meta || (!hasText && !image && !video)) return null

  return (
    <span
      className={`lp-card${hasText ? '' : ' lp-media-only'}`}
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
          {meta.unavailable && !image && !video && (
            <span className="lp-desc">
              {meta.unavailable === 'restricted'
                ? language === 'en' ? 'This site limits previews. Open the link to view the page.' : 'Сайт ограничил предпросмотр. Откройте ссылку, чтобы посмотреть страницу.'
                : language === 'en' ? 'This site did not provide a preview image.' : 'Сайт не предоставил изображение для предпросмотра.'}
            </span>
          )}
        </span>
      )}
      {video ? (
        <PreviewVideo key={video} meta={meta} onError={() => setFailedVideo(true)} />
      ) : image ? (
        <span className="lp-media" onError={() => setFailedImage(true)}>
          <ChatImage src={image} alt={meta.title || 'Изображение по ссылке'} className="lp-image" referrerPolicy="no-referrer" />
          <span className="lp-zoom" aria-hidden="true"><Icon name="search" size={18} /></span>
        </span>
      ) : null}
    </span>
  )
}
