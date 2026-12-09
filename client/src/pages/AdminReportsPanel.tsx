import { Icon } from '../components/ui/Icon'
import Skeleton from '../components/ui/Skeleton'
import { formatAgo } from '../lib/format'

export interface ReportTarget {
  id: string
  username: string
  displayName?: string | null
}
export interface ReportItem {
  id: string
  targetType: string
  targetId: string
  reason: string
  resolved: boolean
  createdAt: string
  contentSnapshot?: string | null
  authorNameSnapshot?: string | null
  reporter: { id: string; username: string; displayName?: string | null }
  targetUser?: ReportTarget | null
}

const REPORT_LABELS: Record<string, string> = {
  user: 'Пользователь',
  message: 'Сообщение',
  dm: 'Личное сообщение',
  discussion: 'Текстовый канал',
  post: 'Сообщение в текстовом канале'
}

// Вкладка «Жалобы» админки: список открытых жалоб и закрытие. Данные и
// обработчик закрытия остаются в AdminPage, панель только показывает список.
export default function AdminReportsPanel({
  reports,
  onResolve
}: {
  reports: ReportItem[] | null
  onResolve: (id: string) => void
}) {
  return (
    <>
      {reports === null ? (
        <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
      ) : reports.length === 0 ? (
        <div className="adm-empty">Открытых жалоб нет 🎉</div>
      ) : (
        <div className="adm-list">
          {reports.map((r) => (
            <div className="adm-row" key={r.id}>
              <div className="adm-rep-ic">
                <Icon name="bell" size={18} />
              </div>
              <div className="adm-meta">
                <div className="adm-name">
                  {REPORT_LABELS[r.targetType] || r.targetType}
                  {r.targetUser && <span className="adm-rep-target">@{r.targetUser.username}</span>}
                </div>
                {r.reason && <div className="adm-rep-reason">«{r.reason}»</div>}
                {r.contentSnapshot && (
                  <div className="adm-rep-snapshot">
                    {r.authorNameSnapshot && <b>{r.authorNameSnapshot}: </b>}«{r.contentSnapshot}»
                  </div>
                )}
                <div className="adm-sub2">
                  от @{r.reporter.username} · {formatAgo(r.createdAt)} · {r.targetType}:{r.targetId.slice(0, 8)}
                </div>
              </div>
              <div className="adm-actions">
                <button className="primary small" onClick={() => onResolve(r.id)}>
                  Закрыть
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="adm-note">
        🔒 Личная переписка зашифрована и НЕ просматривается из панели. Модерация лички — только
        по тому, что приложил жалующийся.
      </div>
    </>
  )
}
