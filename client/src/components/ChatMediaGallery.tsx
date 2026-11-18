import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PersonUser } from '../app/AppData'
import { decryptFile } from '../lib/crypto/e2ee'
import { fileUrl } from '../lib/net/api'
import { loadLinkPreview } from '../lib/net/linkPreviewLoader'
import { formatSize, isGifOnly } from '../lib/format'
import { cx } from '../lib/ui'
import { downloadFile } from '../lib/download'
import VoiceMessage from './VoiceMessage'
import { Icon } from './ui/Icon'

export interface ChatMediaItem {
  id: string
  content: string
  createdAt: string
  deletedAt?: string | null
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  fileKey?: string | null
  delivery?: 'sending' | 'sent' | 'error' | 'read'
  // Сообщение было E2EE: ссылки из него нельзя отдавать серверу даже за превью.
  encrypted?: boolean
  sender: PersonUser
}

export type GalleryTab = 'media' | 'voice' | 'files' | 'links'
type Preview = { url: string; type: 'image' | 'video'; name: string }
type AttachmentKind = 'image' | 'video' | 'voice' | 'file'
type LinkPreviewMeta = { title?: string; site?: string }

const URL_RE = /https?:\/\/[^\s<]+/gi

function cleanUrl(url: string): string {
  return url.replace(/[),.;!?]+$/, '')
}

function linksOf(content: string): string[] {
  return (content.match(URL_RE) || []).map(cleanUrl)
}

function fallbackLinkTitle(item: ChatMediaItem, url: string, host: string): string {
  const messageLabel = item.content.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim()
  if (messageLabel) return messageLabel.slice(0, 160)

  try {
    const parsed = new URL(url)
    const parts = parsed.pathname.split('/').filter(Boolean)
    const raw = decodeURIComponent(parts[parts.length - 1] || '').replace(/\.[a-z0-9]{2,6}$/i, '').replace(/[-_]+/g, ' ').trim()
    if (raw && !/^\d+$/.test(raw)) {
      const label = raw.charAt(0).toLocaleUpperCase('ru-RU') + raw.slice(1)
      return parsed.hostname.includes('wikipedia.org') ? `${label} — Википедия` : label
    }
  } catch {
    /* ниже остаётся безопасный заголовок с доменом */
  }

  return `Ссылка на ${host}`
}

function attachmentKind(item: ChatMediaItem): AttachmentKind {
  const type = (item.attachmentType || '').toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'voice'

  const name = (item.attachmentName || item.attachmentUrl || '').split(/[?#]/)[0].toLowerCase()
  if (/\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/.test(name)) return 'image'
  if (/\.(?:m4v|mov|mp4|ogv|webm)$/.test(name)) return 'video'
  if (/\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav)$/.test(name)) return 'voice'
  return 'file'
}

export function hasChatMedia(item: ChatMediaItem): boolean {
  // Оптимистичные сообщения живут под временным id (pending:…) — в галерею их не пускаем,
  // иначе после подтверждения сервером тот же элемент осядет вторым под настоящим id.
  if (item.delivery === 'sending' || item.delivery === 'error') return false
  return !item.deletedAt && (!!item.attachmentUrl || linksOf(item.content).length > 0)
}

function mergeItems(...lists: ChatMediaItem[][]): ChatMediaItem[] {
  const byId = new Map<string, ChatMediaItem>()
  for (const list of lists) for (const item of list) if (hasChatMedia(item)) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
}

function senderName(item: ChatMediaItem): string {
  return item.sender.displayName || item.sender.username
}

function itemMeta(item: ChatMediaItem): string {
  return `${senderName(item)} · ${new Date(item.createdAt).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })}`
}

function useAttachmentUrl(item: ChatMediaItem): { url: string | null; loading: boolean; failed: boolean } {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!item.attachmentUrl || !item.fileKey) {
      setBlobUrl(null)
      setFailed(false)
      return
    }
    let cancelled = false
    let created: string | null = null
    setBlobUrl(null)
    setFailed(false)
    void (async () => {
      try {
        const response = await fetch(fileUrl(item.attachmentUrl!))
        if (!response.ok) throw new Error('download failed')
        const encrypted = await response.arrayBuffer()
        const blob = await decryptFile(encrypted, item.fileKey!, item.attachmentType || 'application/octet-stream')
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
  }, [item.attachmentType, item.attachmentUrl, item.fileKey])

  if (!item.attachmentUrl) return { url: null, loading: false, failed: false }
  if (!item.fileKey) return { url: fileUrl(item.attachmentUrl), loading: false, failed: false }
  return { url: blobUrl, loading: !blobUrl && !failed, failed }
}

function AttachmentMedia({ item, onPreview }: { item: ChatMediaItem; onPreview: (preview: Preview) => void }) {
  const resource = useAttachmentUrl(item)
  if (resource.loading) return <div className="chat-media-loading-card">Расшифровка…</div>
  if (resource.failed || !resource.url) return <div className="chat-media-error-card">Не удалось открыть вложение</div>

  if (attachmentKind(item) === 'video') {
    return (
      <button
        type="button"
        className="chat-media-tile"
        onClick={() => onPreview({ url: resource.url!, type: 'video', name: item.attachmentName || 'Видео' })}
      >
        <video src={resource.url} preload="metadata" muted />
        <span className="chat-media-play"><Icon name="play" size={17} /></span>
        <small>{itemMeta(item)}</small>
      </button>
    )
  }

  return (
    <button
      type="button"
      className="chat-media-tile"
      onClick={() => onPreview({ url: resource.url!, type: 'image', name: item.attachmentName || 'Изображение' })}
    >
      <img src={resource.url} alt={item.attachmentName || 'Изображение'} loading="lazy" />
      <small>{itemMeta(item)}</small>
    </button>
  )
}

function VoiceMedia({ item }: { item: ChatMediaItem }) {
  const resource = useAttachmentUrl(item)
  return (
    <div className="chat-media-voice-card">
      <div className="chat-media-item-head">
        <span><Icon name="mic" size={15} /> Голосовое сообщение</span>
        <small>{itemMeta(item)}</small>
      </div>
      {resource.loading ? (
        <div className="chat-media-loading-card">Расшифровка…</div>
      ) : resource.failed || !resource.url ? (
        <div className="chat-media-error-card">Не удалось открыть голосовое</div>
      ) : (
        <VoiceMessage src={resource.url} />
      )}
    </div>
  )
}

function FileMedia({ item }: { item: ChatMediaItem }) {
  const resource = useAttachmentUrl(item)
  const details = [item.attachmentType || 'Файл', item.attachmentSize ? formatSize(item.attachmentSize) : '']
    .filter(Boolean)
    .join(' · ')
  if (resource.loading) return <div className="chat-media-loading-card">Расшифровка…</div>
  if (resource.failed || !resource.url) return <div className="chat-media-error-card">Не удалось открыть файл</div>
  return (
    <a
      className="chat-media-file-card"
      href={resource.url}
      target="_blank"
      rel="noreferrer"
      download={item.attachmentName || 'файл'}
      title={`Скачать ${item.attachmentName || 'файл'}`}
      onClick={(event) => {
        event.preventDefault()
        void downloadFile(resource.url!, item.attachmentName || 'файл')
      }}
    >
      <span className="chat-media-file-icon"><Icon name="paperclip" size={20} /></span>
      <span className="chat-media-file-body">
        <b>{item.attachmentName || 'Файл'}</b>
        <small>{details}</small>
        <small>{itemMeta(item)}</small>
      </span>
      <Icon name="download" size={17} />
    </a>
  )
}

function LinkMedia({ item, url, token }: { item: ChatMediaItem; url: string; token?: string | null }) {
  const cardRef = useRef<HTMLAnchorElement | null>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [previewMeta, setPreviewMeta] = useState<LinkPreviewMeta | null>(null)
  let host = url
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch { /* оставляем адрес целиком */ }

  useEffect(() => {
    if (visible || typeof IntersectionObserver === 'undefined' || !cardRef.current) return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setVisible(true)
      observer.disconnect()
    }, { rootMargin: '180px' })
    observer.observe(cardRef.current)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible || !token || item.encrypted) return
    let active = true
    const controller = new AbortController()
    void loadLinkPreview(url, token, controller.signal)
      .then((meta) => {
        if (active) setPreviewMeta(meta)
      })
      .catch(() => {})
    return () => { active = false; controller.abort() }
  }, [token, url, visible, item.encrypted])

  const title = previewMeta?.title?.trim() || fallbackLinkTitle(item, url, host)
  return (
    <a ref={cardRef} className="chat-media-link-card" href={url} target="_blank" rel="noreferrer" title={url}>
      <span className="chat-media-file-icon"><Icon name="link" size={19} /></span>
      <span className="chat-media-file-body">
        <b>{title}</b>
        <small>{previewMeta?.site?.trim() || host}</small>
        <small>{itemMeta(item)}</small>
      </span>
    </a>
  )
}

export default function ChatMediaGallery({
  items,
  conversationKey,
  loadAll,
  token,
  activeTab,
  onTabChange,
}: {
  items: ChatMediaItem[]
  conversationKey: string
  loadAll: () => Promise<ChatMediaItem[]>
  token?: string | null
  activeTab?: GalleryTab
  onTabChange?: (tab: GalleryTab) => void
}) {
  const [internalTab, setInternalTab] = useState<GalleryTab>('media')
  const tab = activeTab ?? internalTab
  const [allItems, setAllItems] = useState<ChatMediaItem[]>(() => mergeItems(items))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [preview, setPreview] = useState<Preview | null>(null)
  const loadAllRef = useRef(loadAll)
  useEffect(() => {
    loadAllRef.current = loadAll
  }, [loadAll])
  const tabsRef = useRef<HTMLDivElement | null>(null)
  const [tabsScroll, setTabsScroll] = useState({ canScrollPrev: false, canScrollNext: false })

  const updateTabsScroll = () => {
    const el = tabsRef.current
    if (!el) return
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth)
    const next = { canScrollPrev: el.scrollLeft > 6, canScrollNext: el.scrollLeft < maxScrollLeft - 6 }
    setTabsScroll((current) =>
      current.canScrollPrev === next.canScrollPrev && current.canScrollNext === next.canScrollNext ? current : next
    )
  }

  useEffect(() => {
    const el = tabsRef.current
    if (!el) return
    updateTabsScroll()
    const onScroll = () => updateTabsScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : null
    resizeObserver?.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      resizeObserver?.disconnect()
    }
  }, [])

  function scrollTabs(direction: 'prev' | 'next') {
    const el = tabsRef.current
    if (!el) return
    el.scrollBy({ left: (direction === 'next' ? 1 : -1) * Math.max(80, Math.round(el.clientWidth * 0.7)), behavior: 'smooth' })
  }

  useEffect(() => {
    setAllItems((current) => mergeItems(current, items))
  }, [items])

  useEffect(() => {
    let cancelled = false
    setInternalTab('media')
    setAllItems(mergeItems(items))
    setLoading(true)
    setError('')
    loadAllRef.current()
      .then((loaded) => {
        if (!cancelled) setAllItems((current) => mergeItems(current, loaded))
      })
      .catch(() => {
        if (!cancelled) setError('Не удалось загрузить всю историю материалов')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // loadAll хранится в ref: перезапускаем запрос только при смене диалога или ручном повторе.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationKey, reload])

  useEffect(() => {
    if (!preview) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setPreview(null)
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [preview])

  const groups = useMemo(() => {
    const media: Array<{ id: string; item: ChatMediaItem; gifUrl?: string }> = []
    const voice: ChatMediaItem[] = []
    const files: ChatMediaItem[] = []
    const links: Array<{ id: string; item: ChatMediaItem; url: string }> = []
    for (const item of allItems) {
      if (item.attachmentUrl) {
        const kind = attachmentKind(item)
        if (kind === 'image' || kind === 'video') media.push({ id: `${item.id}:attachment`, item })
        else if (kind === 'voice') voice.push(item)
        else files.push(item)
      }
      linksOf(item.content).forEach((url, index) => {
        if (isGifOnly(url)) media.push({ id: `${item.id}:gif:${index}`, item, gifUrl: url })
        else links.push({ id: `${item.id}:${index}`, item, url })
      })
    }
    return { media, voice, files, links }
  }, [allItems])

  const tabs: Array<{ id: GalleryTab; label: string; count: number }> = [
    { id: 'media', label: 'Медиа', count: groups.media.length },
    { id: 'voice', label: 'Голосовые', count: groups.voice.length },
    { id: 'files', label: 'Файлы', count: groups.files.length },
    { id: 'links', label: 'Ссылки', count: groups.links.length },
  ]
  const activeCount = tabs.find((item) => item.id === tab)?.count || 0

  // Счётчики приходят после дозагрузки истории и меняют ширину вкладок
  useEffect(() => {
    updateTabsScroll()
  }, [groups])

  return (
    <div className="chat-media-gallery">
      <div className="chat-media-tabs-rail">
        <button
          type="button"
          className="chat-media-tabs-arrow prev"
          onClick={() => scrollTabs('prev')}
          disabled={!tabsScroll.canScrollPrev}
          aria-label="Показать предыдущие вкладки"
        >
          <Icon name="chevron-left" size={14} />
        </button>
        <div ref={tabsRef} className="chat-media-tabs" role="tablist" aria-label="Материалы чата">
          {tabs.map((item) => (
            <button
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={cx('chat-media-tab', tab === item.id && 'active')}
              key={item.id}
              onClick={(event) => {
                if (activeTab === undefined) setInternalTab(item.id)
                onTabChange?.(item.id)
                event.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
              }}
            >
              {item.label}<b>{item.count}</b>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="chat-media-tabs-arrow next"
          onClick={() => scrollTabs('next')}
          disabled={!tabsScroll.canScrollNext}
          aria-label="Показать следующие вкладки"
        >
          <Icon name="chevron-right" size={14} />
        </button>
      </div>

      {loading && <div className="chat-media-state"><span className="chat-media-spinner" /> Загружаем всю историю…</div>}
      {error && (
        <div className="chat-media-state error">
          {error}
          <button type="button" onClick={() => setReload((value) => value + 1)}>Повторить</button>
        </div>
      )}

      {tab === 'media' && groups.media.length > 0 && (
        <div className="chat-media-grid">
          {groups.media.map(({ id, item, gifUrl }) => gifUrl ? (
            <button
              type="button"
              className="chat-media-tile"
              key={id}
              onClick={() => setPreview({ url: gifUrl, type: 'image', name: gifUrl.includes('#sticker') ? 'Стикер' : 'GIF' })}
            >
              <img src={gifUrl} alt={gifUrl.includes('#sticker') ? 'Стикер' : 'GIF'} loading="lazy" referrerPolicy="no-referrer" />
              <small>{itemMeta(item)}</small>
            </button>
          ) : (
            <AttachmentMedia key={id} item={item} onPreview={setPreview} />
          ))}
        </div>
      )}

      {tab === 'voice' && groups.voice.length > 0 && (
        <div className="chat-media-list">{groups.voice.map((item) => <VoiceMedia key={item.id} item={item} />)}</div>
      )}

      {tab === 'files' && groups.files.length > 0 && (
        <div className="chat-media-list">{groups.files.map((item) => <FileMedia key={item.id} item={item} />)}</div>
      )}

      {tab === 'links' && groups.links.length > 0 && (
        <div className="chat-media-list">
          {groups.links.map(({ id, item, url }) => <LinkMedia key={id} item={item} url={url} token={token} />)}
        </div>
      )}

      {!loading && activeCount === 0 && (
        <div className="chat-media-empty">
          <Icon name={tab === 'voice' ? 'mic' : tab === 'media' ? 'image' : tab === 'links' ? 'link' : 'paperclip'} size={24} />
          <span>{tab === 'voice' ? 'Голосовых сообщений пока нет' : tab === 'media' ? 'Изображений и GIF пока нет' : tab === 'links' ? 'Ссылок пока нет' : 'Файлов пока нет'}</span>
        </div>
      )}

      {preview ? createPortal(
        <div className="avatar-viewer chat-media-viewer" role="dialog" aria-modal="true" aria-label={preview.name} onMouseDown={() => setPreview(null)}>
          <button type="button" className="avatar-viewer-close" aria-label="Закрыть" onClick={() => setPreview(null)}>×</button>
          {preview.type === 'video' ? (
            <video className="chat-media-viewer-video" src={preview.url} controls autoPlay onMouseDown={(event) => event.stopPropagation()} />
          ) : (
            <img className="avatar-viewer-image" src={preview.url} alt={preview.name} onMouseDown={(event) => event.stopPropagation()} />
          )}
        </div>,
        document.body
      ) : null}
    </div>
  )
}
