import { useEffect, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { ProfileAvatar, ProfileName } from '../../components/ui/UserProfile'
import CreateDiscussionModal from './CreateDiscussionModal'
import { Icon } from '../../components/ui/Icon'
import Skeleton from '../../components/ui/Skeleton'
import { cx } from '../../lib/ui'
import { api } from '../../lib/net/api'
import { formatAgo, plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import CmSection from './CmSection'
import './discussions.css'

interface DiscussionItem {
  id: string
  title: string
  tags: string[]
  pinned: boolean
  createdAt: string
  updatedAt: string
  author: { id: string; username: string; displayName?: string | null; avatarUrl?: string | null }
  posts: number
  preview: string
}

export default function Discussions() {
  const community = useOutletContext<Community>()
  const nav = useNavigate()
  const { token } = useAppCtx()
  const { unreadDiscussions } = useAppData()

  const [items, setItems] = useState<DiscussionItem[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [onlyPinned, setOnlyPinned] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const d = await api.listDiscussions(community.id, token)
      setItems(d.discussions)
    } catch {
      setItems([])
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [community.id, token])

  function openThread(id: string) {
    void nav(`/communities/${community.id}/discussions/${id}`)
  }

  const query = q.trim().toLowerCase()
  let shown = items
  if (onlyPinned) shown = shown.filter((d) => d.pinned)
  if (tagFilter) shown = shown.filter((d) => d.tags.includes(tagFilter))
  if (query)
    shown = shown.filter(
      (d) =>
        d.title.toLowerCase().includes(query) ||
        d.preview.toLowerCase().includes(query) ||
        d.tags.some((t) => t.toLowerCase().includes(query))
    )

  const tagCounts = new Map<string, number>()
  items.forEach((d) => d.tags.forEach((t) => tagCounts.set(t, (tagCounts.get(t) || 0) + 1)))
  const popularTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  const recent = [...items].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt)).slice(0, 4)

  function renderCard(d: DiscussionItem) {
    return (
      <div
        className={cx('ds-card', d.pinned && 'pinned')}
        key={d.id}
        role="button"
        tabIndex={0}
        onClick={() => openThread(d.id)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openThread(d.id)
          }
        }}
      >
        {d.pinned && (
          <div className="ds-pinned-label">
            <Icon name="pin" size={13} /> Закреплённая тема
          </div>
        )}
        <div className="ds-card-top">
          <span className="ds-card-ic">
            <Icon name="chat" size={20} />
          </span>
          <div className="ds-card-main">
            <div className="ds-card-title">
              {d.title}
              {unreadDiscussions[d.id] && (
                <span className="ds-card-unread" title="Есть непрочитанное">
                  {unreadDiscussions[d.id].count > 99 ? '99+' : unreadDiscussions[d.id].count}
                </span>
              )}
            </div>
            {d.preview && <div className="ds-card-preview">{d.preview}</div>}
            {d.tags.length > 0 && (
              <div className="ds-card-tags">
                {d.tags.map((t) => (
                  <span
                    className="ds-tag"
                    key={t}
                    onClick={(e) => {
                      e.stopPropagation()
                      setTagFilter(t)
                    }}
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="ds-card-foot">
          <span className="ds-card-author">
            <ProfileAvatar user={d.author} size={22} />
            <ProfileName user={d.author} />
          </span>
          <span className="ds-card-stats">
            <Icon name="chat" size={14} /> {d.posts} {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')} ·{' '}
            {formatAgo(d.updatedAt)}
          </span>
        </div>
      </div>
    )
  }

  const right = (
    <div>
      <div className="ds-rp-title">Популярные теги</div>
      <div className="ds-rp-card">
        {popularTags.length === 0 ? (
          <div className="ds-rp-empty">Тегов пока нет</div>
        ) : (
          <div className="ds-tagcloud">
            {popularTags.map(([t, c]) => (
              <button className="ds-tag" key={t} onClick={() => setTagFilter(t)}>
                {t} <b>{c}</b>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="ds-rp-title">Недавно активные</div>
      <div className="ds-rp-card">
        {recent.length === 0 ? (
          <div className="ds-rp-empty">Пока пусто</div>
        ) : (
          recent.map((d) => (
            <button className="ds-recent" key={d.id} onClick={() => openThread(d.id)}>
              <Icon name="chat" size={16} />
              <div className="ds-recent-info">
                <div className="ds-recent-title">{d.title}</div>
                <div className="ds-recent-sub">
                  {d.posts} {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')} · {formatAgo(d.updatedAt)}
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )

  return (
    <CmSection right={right}>
      <div className="ds-head">
        <div>
          <h1>Текстовые каналы</h1>
          <p>Переписка в сообществе</p>
        </div>
        <button
          className="ds-new"
          onClick={() => {
            setCreateOpen(true)
          }}
        >
          <Icon name="plus" size={18} /> Создать канал
        </button>
      </div>

      <div className="ds-search">
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти канал" />
      </div>

      <div className="ds-chips">
        <button
          className={cx('ds-chip', !onlyPinned && !tagFilter && 'active')}
          onClick={() => {
            setOnlyPinned(false)
            setTagFilter(null)
          }}
        >
          Все
        </button>
        <button
          className={cx('ds-chip', onlyPinned && 'active')}
          onClick={() => {
            setOnlyPinned((p) => !p)
            setTagFilter(null)
          }}
        >
          <Icon name="pin" size={14} /> Закреплённые
        </button>
        {tagFilter && (
          <button className="ds-chip active" onClick={() => setTagFilter(null)}>
            {tagFilter} ✕
          </button>
        )}
      </div>

      {loading ? (
        <div className="ds-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 10 }}>
          <Skeleton width="60%" height={18} />
          <Skeleton width="45%" height={18} />
          <Skeleton width="70%" height={18} />
        </div>
      ) : shown.length === 0 ? (
        <div className="ds-empty">
          {items.length === 0 ? 'Текстовых каналов пока нет. Создайте первый!' : 'Ничего не найдено'}
        </div>
      ) : (
        <div className="ds-list">{shown.map(renderCard)}</div>
      )}

      {createOpen && (
        <CreateDiscussionModal serverId={community.id} onClose={() => setCreateOpen(false)} onCreated={openThread} />
      )}
    </CmSection>
  )
}
