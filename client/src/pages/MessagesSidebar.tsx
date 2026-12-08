import { useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import Badge from '../components/ui/Badge'
import { useUserProfile } from '../components/ui/UserProfile'
import Popover from '../components/ui/Popover'
import { useAppData, type Conversation, type GroupDm } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { cx } from '../lib/ui'
import { convoTime, renderPreview } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import ConversationPreview from '../components/chat/ConversationPreview'
import CreateGroupDmModal from './CreateGroupDmModal'

// Левая колонка вкладки «Сообщения»: сам список диалогов, а не навигация по фильтрам.
// Личные и групповые идут ОДНИМ списком по времени последнего сообщения — так же, как
// они приходят: разделение на две секции заставляло искать свежий ответ в двух местах.
//
// Раньше здесь стояли фильтры (Все / Непрочитанные / Личные / Групповые / Запросы), а
// список жил отдельной страницей. Действия со строкой (профиль, звонок, закрепить,
// убрать) переехали сюда в контекстное меню: на узкой колонке им не место рядами.

export type MessagesTab = 'all' | 'unread' | 'groups'

export function isMessagesTab(value: unknown): value is MessagesTab {
  return value === 'all' || value === 'unread' || value === 'groups'
}

// Сколько строк показываем сразу. Остальное — по кнопке: список открыт всегда, и
// длинная лента диалогов вытесняла бы из поля зрения то, ради чего сюда заходят.
const SHOWN_AT_FIRST = 8

type Row =
  | { kind: 'dm'; id: string; at: string; convo: Conversation }
  | { kind: 'group'; id: string; at: string; group: GroupDm }

export default function MessagesSidebar() {
  const nav = useNavigate()
  const location = useLocation()
  const voice = useVoiceCtx()
  const { openUserProfile } = useUserProfile()
  const {
    conversations, unreadDms, unreadSecretDms, groupDms, unreadGroupDms,
    friends, online, nameOf, favorites, toggleFavorite,
  } = useAppData()

  // Стартовая вкладка может прийти в адресе (?tab=groups) — так «Мои группы» на
  // «Главной» открывают сразу групповые чаты, а не общий список.
  const [tab, setTab] = useState<MessagesTab>(() => {
    const requested = new URLSearchParams(location.search).get('tab')
    return isMessagesTab(requested) ? requested : 'all'
  })
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState(false)
  // Точка задаётся при открытии: у строки меню открывается и по «…», и по
  // правому клику в любом месте строки, единого элемента-якоря у них нет.
  const [menuFor, setMenuFor] = useState<{ key: string; x: number; y: number } | null>(null)
  function toggleMenu(key: string, x: number, y: number) {
    setMenuFor((current) => (current?.key === key ? null : { key, x, y }))
  }
  const [newOpen, setNewOpen] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const [newQ, setNewQ] = useState('')

  // «Убрать из списка» — локально, история на сервере остаётся: прячем диалог, пока в
  // нём не появится сообщение свежее момента скрытия. Ключ теперь включает поток
  // (dm:main:id / dm:secret:id); старые записи по одному id переносим в обычный чат,
  // иначе скрытые когда-то диалоги всплыли бы обратно после обновления.
  const [hidden, setHidden] = useState<Record<string, string>>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('hiddenConvos') || '{}') as Record<string, string>
      const migrated: Record<string, string> = {}
      for (const [key, value] of Object.entries(stored)) {
        migrated[key.startsWith('dm:') || key.startsWith('group:') ? key : `dm:main:${key}`] = value
      }
      return migrated
    } catch {
      return {}
    }
  })
  function hideConvo(id: string) {
    setHidden((prev) => {
      const next = { ...prev, [id]: new Date().toISOString() }
      localStorage.setItem('hiddenConvos', JSON.stringify(next))
      return next
    })
  }

  const query = q.trim().toLocaleLowerCase('ru-RU')
  // Секретный поток — отдельная строка списка, поэтому и ключ, и путь, и счётчик
  // непрочитанного у него свои.
  const rowKey = (row: Row) => (row.kind === 'dm' ? `dm:${row.convo.thread}:${row.id}` : `group:${row.id}`)
  const rowUnread = (row: Row) =>
    row.kind === 'dm'
      ? (row.convo.thread === 'secret' ? unreadSecretDms[row.id] : unreadDms[row.id])
      : unreadGroupDms[row.id]
  const rowPath = (row: Row) =>
    row.kind === 'dm'
      ? `/messages/${row.id}${row.convo.thread === 'secret' ? '?thread=secret' : ''}`
      : `/messages/group/${row.id}`
  const unreadTotal = conversations.filter((c) =>
    c.thread === 'secret' ? unreadSecretDms[c.user.id] : unreadDms[c.user.id]
  ).length
    + Object.keys(unreadGroupDms).length

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    for (const convo of conversations) {
      const key = `dm:${convo.thread}:${convo.user.id}`
      const hiddenAt = hidden[key]
      if (hiddenAt && new Date(convo.lastAt).getTime() <= new Date(hiddenAt).getTime()) continue
      if (query && !nameOf(convo.user).toLocaleLowerCase('ru-RU').includes(query)) continue
      if (tab === 'unread' && !(convo.thread === 'secret' ? unreadSecretDms[convo.user.id] : unreadDms[convo.user.id])) continue
      if (tab === 'groups') continue
      out.push({ kind: 'dm', id: convo.user.id, at: convo.lastAt, convo })
    }
    for (const group of groupDms) {
      if (query && !group.name.toLocaleLowerCase('ru-RU').includes(query)) continue
      if (tab === 'unread' && !unreadGroupDms[group.id]) continue
      out.push({ kind: 'group', id: group.id, at: group.lastMessage?.createdAt || group.updatedAt, group })
    }
    return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
  }, [conversations, groupDms, hidden, query, tab, unreadDms, unreadSecretDms, unreadGroupDms, nameOf])

  const visible = expanded ? rows : rows.slice(0, SHOWN_AT_FIRST)
  const newFriends = friends.filter((f) => !newQ.trim() || nameOf(f).toLowerCase().includes(newQ.trim().toLowerCase()))

  function isActive(row: Row): boolean {
    if (row.kind !== 'dm') return location.pathname === `/messages/group/${row.id}`
    const secret = new URLSearchParams(location.search).get('thread') === 'secret'
    return location.pathname === `/messages/${row.id}` && secret === (row.convo.thread === 'secret')
  }

  function open(row: Row) {
    void nav(rowPath(row))
  }

  function preview(row: Row) {
    if (row.kind === 'dm') return <ConversationPreview convo={row.convo} />
    const last = row.group.lastMessage
    if (!last) return 'Группа создана'
    // В группе важно, КТО написал: без имени непонятно, тебя зовут или обсуждают.
    return (
      <>
        <span className="ms-row-sender">{nameOf(last.sender)}:</span>{' '}
        {last.content ? renderPreview(last.content, last.id) : attachmentPreview(last) || '—'}
      </>
    )
  }

  function renderRow(row: Row) {
    const unread = rowUnread(row)
    const name = row.kind === 'dm' ? nameOf(row.convo.user) : row.group.name
    const key = rowKey(row)
    return (
      <div className={cx('ms-row', isActive(row) && 'active', !!unread && 'unread')} key={key}>
        <button
          type="button"
          className="ms-row-main"
          onClick={() => open(row)}
          onContextMenu={(event) => {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            toggleMenu(key, rect.right - 6, rect.top + 32)
          }}
        >
          <Avatar
            name={name}
            url={row.kind === 'dm' ? row.convo.user.avatarUrl : row.group.avatarUrl}
            size={44}
            online={row.kind === 'dm' ? online.has(row.id) : undefined}
          />
          <span className="ms-row-body">
            <span className="ms-row-top">
              <span className="ms-row-name">{name}</span>
              {row.kind === 'dm' && row.convo.thread === 'secret' && (
                <Icon name="lock" size={12} className="ms-row-lock" />
              )}
              {row.kind === 'dm' && favorites.has(row.id) && <Icon name="star" size={12} className="ms-row-star" />}
              <span className="ms-row-time">{convoTime(row.at)}</span>
            </span>
            <span className="ms-row-bottom">
              <span className="ms-row-last">{preview(row)}</span>
              {unread ? <Badge tone="brand" className="ms-row-unread">{unread > 99 ? '99+' : unread}</Badge> : null}
            </span>
          </span>
        </button>

        <button
          type="button"
          className={cx('ms-row-more', menuFor?.key === key && 'active')}
          title="Ещё"
          aria-label={`Действия: ${name}`}
          aria-haspopup="menu"
          aria-expanded={menuFor?.key === key}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            toggleMenu(key, rect.right + 2, rect.bottom + 2)
          }}
        >
          <Icon name="dots" size={16} />
        </button>

        {menuFor?.key === key && (
          <Popover
            open
            point={{ x: menuFor.x, y: menuFor.y }}
            align="end"
            onClose={() => setMenuFor(null)}
            className="bare"
          >
            <div className="ms-header-menu ms-row-menu" role="menu" aria-label={`Действия: ${name}`}>
              {row.kind === 'dm' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuFor(null)
                      void nav(row.convo.thread === 'secret' ? `/messages/${row.id}` : `/messages/${row.id}?thread=secret`)
                    }}
                  >
                    <Icon name={row.convo.thread === 'secret' ? 'chat' : 'lock'} size={16} />{' '}
                    {row.convo.thread === 'secret' ? 'Обычный чат' : 'Секретный чат'}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { openUserProfile(row.convo.user); setMenuFor(null) }}>
                    <Icon name="friends" size={16} /> Открыть профиль
                  </button>
                  <button type="button" role="menuitem" onClick={() => { voice.startCall(row.convo.user); setMenuFor(null) }}>
                    <Icon name="phone" size={16} /> Позвонить
                  </button>
                  <button type="button" role="menuitem" onClick={() => { toggleFavorite(row.id); setMenuFor(null) }}>
                    <Icon name="star" size={16} className={favorites.has(row.id) ? 'ms-menu-star-pinned' : undefined} />
                    {favorites.has(row.id) ? ' Открепить' : ' Закрепить'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ms-header-menu-danger"
                    onClick={() => { hideConvo(key); setMenuFor(null) }}
                  >
                    <Icon name="trash" size={16} /> Убрать из списка
                  </button>
                </>
              ) : (
                <button type="button" role="menuitem" onClick={() => { open(row); setMenuFor(null) }}>
                  <Icon name="chat" size={16} /> Открыть беседу
                </button>
              )}
            </div>
          </Popover>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="ms-side">
        <div className="ms-side-top">
          <div className="ms-side-title">Сообщения</div>
          <button className="ms-icon-btn" title="Новое сообщение" onClick={() => setNewOpen(true)}>
            <Icon name="edit" size={18} />
          </button>
        </div>

        <div className="ms-side-search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск" aria-label="Поиск по диалогам" />
        </div>

        <div className="ms-chips" role="tablist" aria-label="Фильтр диалогов">
          <button
            role="tab"
            aria-selected={tab === 'all'}
            className={cx('ms-chip', tab === 'all' && 'active')}
            onClick={() => setTab('all')}
          >
            Все
          </button>
          <button
            role="tab"
            aria-selected={tab === 'unread'}
            className={cx('ms-chip', tab === 'unread' && 'active')}
            onClick={() => setTab('unread')}
          >
            Непрочитанные
            {unreadTotal > 0 && <span className="ms-chip-count">{unreadTotal}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'groups'}
            className={cx('ms-chip', tab === 'groups' && 'active')}
            onClick={() => setTab('groups')}
          >
            Группы
            {groupDms.length > 0 && <span className="ms-chip-count">{groupDms.length}</span>}
          </button>
        </div>

        <div className="ms-rows">
          {visible.length === 0 ? (
            <div className="ms-rows-empty">
              {query
                ? 'Ничего не нашлось'
                : tab === 'unread'
                  ? 'Непрочитанных нет'
                  : tab === 'groups'
                    ? 'Групповых чатов пока нет'
                    : 'Диалогов пока нет'}
            </div>
          ) : (
            visible.map(renderRow)
          )}
        </div>

        {rows.length > SHOWN_AT_FIRST && (
          <button type="button" className="ms-rows-more" onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Свернуть' : 'Показать больше'}
            <Icon name="chevron" size={14} className={cx('ms-rows-more-ic', expanded && 'up')} />
          </button>
        )}

      </div>

      {newOpen && (
        <Modal title="Новое сообщение" onClose={() => setNewOpen(false)}>
          <button
            type="button"
            className="ms-new-group"
            onClick={() => {
              setNewOpen(false)
              setGroupOpen(true)
            }}
          >
            <Icon name="group" size={20} />
            <span><b>Новый групповой чат</b><small>Выберите от двух друзей</small></span>
            <Icon name="chevron" size={16} />
          </button>
          <div className="ms-new-search">
            <Icon name="search" size={18} />
            <input autoFocus value={newQ} onChange={(e) => setNewQ(e.target.value)} placeholder="Найти друга" />
          </div>
          <div className="ms-new-list">
            {newFriends.length === 0 ? (
              <div className="ms-new-empty">{friends.length === 0 ? 'Сначала добавьте друзей' : 'Никого не нашлось'}</div>
            ) : (
              newFriends.map((f) => (
                <button
                  key={f.id}
                  className="ms-new-item"
                  onClick={() => {
                    setNewOpen(false)
                    void nav(`/messages/${f.id}`)
                  }}
                >
                  <Avatar name={nameOf(f)} url={f.avatarUrl} size={36} online={online.has(f.id)} />
                  <span>{nameOf(f)}</span>
                </button>
              ))
            )}
          </div>
        </Modal>
      )}
      {groupOpen && <CreateGroupDmModal onClose={() => setGroupOpen(false)} />}
    </>
  )
}
