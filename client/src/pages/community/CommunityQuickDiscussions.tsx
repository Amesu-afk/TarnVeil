import { useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../../components/ui/Icon'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { api } from '../../lib/net/api'
import { formatAgo, plural } from '../../lib/format'
import { cx } from '../../lib/ui'
import CreateDiscussionModal from './CreateDiscussionModal'
import { useCommunitySection } from '../../hooks/useCommunitySection'

interface DiscussionPreview {
  id: string
  title: string
  pinned: boolean
  posts: number
  updatedAt: string
  preview?: string
  tags?: string[]
}
const PAGE_SIZE = 8

export default function CommunityQuickDiscussions({ serverId, focus = false }: { serverId: string; focus?: boolean }) {
  const nav = useNavigate()
  const { token } = useAppCtx()
  const { socket, unreadDiscussions } = useAppData()
  const section = useRef<HTMLElement>(null)
  const bodyId = useId()
  const [expanded, setExpanded] = useCommunitySection(serverId, 'text')
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; items: DiscussionPreview[] }>({ status: 'loading', items: [] })
  const [query, setQuery] = useState('')
  const [onlyPinned, setOnlyPinned] = useState(false)
  const [tagFilter, setTagFilter] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void api.listDiscussions(serverId, token).then((result: { discussions?: DiscussionPreview[] }) => {
      if (!cancelled) setState({ status: 'ready', items: Array.isArray(result.discussions) ? result.discussions : [] })
    }).catch(() => {
      if (!cancelled) setState({ status: 'error', items: [] })
    })
    return () => { cancelled = true }
  }, [serverId, token, reload])

  useEffect(() => {
    if (!socket) return
    let timer: ReturnType<typeof setTimeout> | undefined
    function onActivity(event: { serverId: string }) {
      if (event.serverId !== serverId) return
      clearTimeout(timer)
      timer = setTimeout(() => setReload((value) => value + 1), 200)
    }
    socket.on('discussion_activity', onActivity)
    return () => { clearTimeout(timer); socket.off('discussion_activity', onActivity) }
  }, [socket, serverId])

  useEffect(() => {
    if (focus) {
      setExpanded(true)
      section.current?.scrollIntoView?.({ block: 'start' })
    }
  }, [focus, setExpanded])

  const search = query.trim().toLocaleLowerCase('ru')
  const shown = [...state.items].filter((item) =>
    (!onlyPinned || item.pinned) && (!tagFilter || item.tags?.includes(tagFilter)) &&
    (!search || [item.title, item.preview || '', ...(item.tags || [])].some((value) => value.toLocaleLowerCase('ru').includes(search))),
  ).sort((a, b) => Number(b.pinned) - Number(a.pinned) || +new Date(b.updatedAt) - +new Date(a.updatedAt))
  const tags = [...new Set(state.items.flatMap((item) => item.tags || []))].sort((a, b) => a.localeCompare(b, 'ru'))
  function openThread(id: string) { void nav(`/communities/${serverId}/discussions/${id}`) }

  return <section className="cmq-section" aria-label="Текстовые каналы" ref={section}>
    <div className="cmq-section-head">
      <h2 aria-label="Текстовые каналы"><button type="button" className="cmq-section-toggle" aria-label={expanded ? 'Свернуть текстовые каналы' : 'Развернуть текстовые каналы'} aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}><Icon name={expanded ? 'chevron' : 'chevron-right'} size={15} /><Icon name="chat" size={17} /><span>Текстовые каналы</span>{state.status === 'ready' && <span className="cmq-section-count" aria-hidden="true" data-i18n-skip>{state.items.length}</span>}</button></h2>
      <button type="button" className="cmq-button" onClick={() => { setExpanded(true); setCreateOpen(true) }}><Icon name="plus" size={15} />Создать канал</button>
    </div>
    <div id={bodyId} hidden={!expanded}>
    {expanded && <>
    <div className="cmq-topic-tools">
      <label className="cmq-topic-search"><Icon name="search" size={16} /><input type="search" aria-label="Найти канал" placeholder="Найти канал" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE_SIZE) }} /></label>
      <div className="cmq-topic-filters" role="group" aria-label="Фильтры каналов">
        <button type="button" className={cx('cmq-topic-filter', !onlyPinned && !tagFilter && 'active')} aria-pressed={!onlyPinned && !tagFilter} onClick={() => { setOnlyPinned(false); setTagFilter(''); setLimit(PAGE_SIZE) }}>Все</button>
        <button type="button" className={cx('cmq-topic-filter', onlyPinned && 'active')} aria-pressed={onlyPinned} onClick={() => { setOnlyPinned((value) => !value); setLimit(PAGE_SIZE) }}><Icon name="pin" size={13} />Закреплённые</button>
        {tags.length > 0 && <select className="cmq-topic-tags" aria-label="Тег канала" value={tagFilter} onChange={(event) => { setTagFilter(event.target.value); setLimit(PAGE_SIZE) }}>
          <option value="">Все теги</option>{tags.map((tag) => <option key={tag} value={tag} data-i18n-skip>{tag}</option>)}
        </select>}
      </div>
    </div>
    {state.status === 'loading' ? <div className="cmq-section-empty" role="status">Загрузка каналов…</div> : state.status === 'error' ? <div className="cmq-section-empty" role="status">Не удалось загрузить каналы.<button type="button" className="cmq-link" onClick={() => { setState({ status: 'loading', items: [] }); setReload((value) => value + 1) }}>Попробовать снова</button></div> : shown.length > 0 ? <>
      <div className="cmq-discussions">{shown.slice(0, limit).map((discussion) => {
        const unread = unreadDiscussions[discussion.id]?.count || 0
        return <button type="button" className="cmq-discussion" key={discussion.id} onClick={() => openThread(discussion.id)}>
          <span className="cmq-discussion-icon"><Icon name={discussion.pinned ? 'pin' : 'chat'} size={21} /></span>
          <span className="cmq-discussion-info"><span className="cmq-discussion-title" data-i18n-skip>{discussion.title}</span>{discussion.preview?.trim() && <span className="cmq-discussion-preview" data-i18n-skip>{discussion.preview}</span>}<span className="cmq-channel-sub">{discussion.posts} {plural(discussion.posts, 'сообщение', 'сообщения', 'сообщений')} · {formatAgo(discussion.updatedAt)}</span></span>
          {unread > 0 && <span className="cm-unread" aria-label={`Непрочитанных: ${unread}`}>{unread > 99 ? '99+' : unread}</span>}<Icon name="chevron-right" size={16} className="cmq-channel-arrow" />
        </button>
      })}</div>
      {shown.length > limit && <button type="button" className="cmq-topic-more cmq-link" onClick={() => setLimit((value) => value + PAGE_SIZE)}>Показать ещё<Icon name="chevron-down" size={14} /></button>}
    </> : <div className="cmq-section-empty">{state.items.length === 0 ? 'Текстовых каналов пока нет.' : 'Ничего не найдено'}</div>}
    </>}
    </div>
    {createOpen && <CreateDiscussionModal serverId={serverId} onClose={() => setCreateOpen(false)} onCreated={openThread} />}
  </section>
}
