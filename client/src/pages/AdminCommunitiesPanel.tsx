import Avatar from '../components/ui/Avatar'
import Skeleton from '../components/ui/Skeleton'
import { plural } from '../lib/format'
import type { AdminServer } from '../lib/net/api'

// Вкладка «Сообщества» админки: список сообществ и отметка «официальное»
// для экрана первого входа. Данные и переключение остаются в AdminPage.
export default function AdminCommunitiesPanel({
  servers,
  officialBusy,
  onToggleOfficial
}: {
  servers: AdminServer[] | null
  officialBusy: string | null
  onToggleOfficial: (server: AdminServer) => void
}) {
  return (
    <>
      <div className="adm-note">
        Официальное сообщество видит новичок на экране первого входа и вступает в него одним
        кликом, без приглашения. Приветственный чат — закреплённый текстовый канал этого
        сообщества (если закреплённых нет, берём самое живое).
      </div>
      {servers === null ? (
        <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
      ) : servers.length === 0 ? (
        <div className="adm-empty">Сообществ пока нет</div>
      ) : (
        <div className="adm-list">
          {servers.map((s) => (
            <div className="adm-row" key={s.id}>
              <Avatar name={s.name} url={s.avatarUrl} size={44} />
              <div className="adm-meta">
                <div className="adm-name">
                  {s.name}
                  {s.isOfficial && <span className="adm-badge official">официальное</span>}
                </div>
                <div className="adm-sub2">
                  {s.ownerName} · {s.memberCount}{' '}
                  {plural(s.memberCount, 'участник', 'участника', 'участников')} · {s.discussionCount}{' '}
                  {plural(s.discussionCount, 'текстовый канал', 'текстовых канала', 'текстовых каналов')}
                </div>
              </div>
              <label className="adm-official-toggle">
                <span>Официальное</span>
                <input
                  type="checkbox"
                  className="toggle-switch"
                  checked={s.isOfficial}
                  disabled={officialBusy === s.id}
                  onChange={() => onToggleOfficial(s)}
                />
              </label>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
