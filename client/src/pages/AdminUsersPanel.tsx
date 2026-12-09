import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import Skeleton from '../components/ui/Skeleton'
import { cx } from '../lib/ui'
import { plural } from '../lib/format'

export interface AdminUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  isGuest?: boolean
  createdAt: string
  lastSeenAt?: string | null
  bannedAt?: string | null
  bannedUntil?: string | null
  bannedReason?: string | null
  isAdmin?: boolean
  mustChangePassword?: boolean
  // Признаки резервных копий ключа переписки: видно ДО сброса пароля, чем он кончится.
  hasEscrowBackup?: boolean
  hasRecoveryCode?: boolean
  _count?: { messages: number; ownedServers: number; memberships: number }
}

// Активен ли бан (срок не истёк или бессрочный) — то же правило, что на сервере.
function banActive(u: AdminUser): boolean {
  if (!u.bannedAt) return false
  if (!u.bannedUntil) return true
  return new Date(u.bannedUntil).getTime() > Date.now()
}

// Вкладка «Пользователи» админки: поиск, фильтр «без копии ключа», список
// с действиями и подгрузка страниц. Данные, загрузка и модалки бана /
// восстановления доступа остаются в AdminPage и приходят колбэками.
export default function AdminUsersPanel({
  users,
  q,
  onQueryChange,
  onlyKeyless,
  onToggleKeyless,
  keylessCount,
  usersNextOffset,
  usersLoading,
  onLoadMore,
  onBan,
  onUnban,
  onDelete,
  onOpenAccess,
  lastSeenLabel
}: {
  users: AdminUser[] | null
  q: string
  onQueryChange: (value: string) => void
  onlyKeyless: boolean
  onToggleKeyless: () => void
  keylessCount: number
  usersNextOffset: number | null
  usersLoading: boolean
  onLoadMore: () => void
  onBan: (user: AdminUser) => void
  onUnban: (user: AdminUser) => void
  onDelete: (user: AdminUser) => void
  onOpenAccess: (user: AdminUser) => void
  lastSeenLabel: (id: string, fallback?: string | null) => string
}) {
  const shownUsers = users ?? []
  return (
    <>
      <div className="adm-toolbar">
        <div className="adm-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => onQueryChange(e.target.value)} placeholder="Поиск по имени или логину" />
        </div>
        {keylessCount > 0 && (
          <button
            type="button"
            className={cx('ghost-btn small', onlyKeyless && 'active')}
            onClick={onToggleKeyless}
            title="Ни копии ключа у администратора, ни своего кода: забудут пароль — переписка пропадёт безвозвратно. Попросите их зайти в приложение."
          >
            Без копии ключа: {keylessCount}
          </button>
        )}
      </div>
      {onlyKeyless && (
        <div className="adm-keyless-hint">
          Этим людям нечем вернуть переписку, если они забудут пароль. Достаточно, чтобы
          каждый из них один раз вошёл в приложение — копия ключа создастся сама.
        </div>
      )}
      {users === null ? (
        <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
      ) : shownUsers.length === 0 ? (
        <div className="adm-empty">Никого не найдено</div>
      ) : (
        <div className="adm-list">
          {shownUsers.map((u) => {
            const banned = banActive(u)
            return (
              <div className={cx('adm-row', banned && 'banned')} key={u.id}>
                <Avatar name={u.displayName || u.username} url={u.avatarUrl} size={40} />
                <div className="adm-meta">
                  <div className="adm-name">
                    {u.displayName || u.username}
                    {u.isAdmin && <span className="adm-badge admin">админ</span>}
                    {u.isGuest && <span className="adm-badge guest">гость</span>}
                    {u.mustChangePassword && <span className="adm-badge password">смена пароля</span>}
                    {banned && <span className="adm-badge ban">бан</span>}
                    {!u.isAdmin && !u.hasEscrowBackup && !u.hasRecoveryCode && (
                      <span className="adm-badge nokey" title="Ни копии ключа у администратора, ни своего кода: если этот человек забудет пароль, прежнюю переписку не вернуть ничем">
                        без копии ключа
                      </span>
                    )}
                  </div>
                  <div className="adm-sub2">
                    @{u.username} · {u._count?.messages ?? 0}{' '}
                    {plural(u._count?.messages ?? 0, 'сообщение', 'сообщения', 'сообщений')} ·{' '}
                    {u._count?.ownedServers ?? 0}{' '}
                    {plural(u._count?.ownedServers ?? 0, 'сообщество', 'сообщества', 'сообществ')} ·{' '}
                    {lastSeenLabel(u.id, u.lastSeenAt)}
                  </div>
                  {banned && (
                    <div className="adm-baninfo">
                      🔒 {u.bannedReason || 'без причины'}
                      {u.bannedUntil
                        ? ` · до ${new Date(u.bannedUntil).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })}`
                        : ' · бессрочно'}
                    </div>
                  )}
                </div>
                {!u.isAdmin && (
                  <div className="adm-actions">
                    <button className="ghost-btn small" onClick={() => onOpenAccess(u)}>
                      Восстановить доступ
                    </button>
                    {banned ? (
                      <button className="ghost-btn small" onClick={() => onUnban(u)}>
                        Разбанить
                      </button>
                    ) : (
                      <button className="ghost-btn small" onClick={() => onBan(u)}>
                        Бан
                      </button>
                    )}
                    <button className="btn-danger small" onClick={() => onDelete(u)}>
                      Удалить
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      {usersNextOffset !== null && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--sp-3)' }}>
          <button
            type="button"
            className="ghost-btn small"
            disabled={usersLoading}
            onClick={onLoadMore}
          >
            {usersLoading ? 'Загрузка…' : 'Показать ещё'}
          </button>
        </div>
      )}
    </>
  )
}
