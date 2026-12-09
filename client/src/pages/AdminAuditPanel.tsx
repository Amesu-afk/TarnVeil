import Skeleton from '../components/ui/Skeleton'
import { formatAgo } from '../lib/format'

export interface AuditItem {
  id: string
  adminName: string
  action: string
  targetType: string
  targetId: string
  targetName?: string | null
  details: string
  createdAt: string
}

const ACTION_LABELS: Record<string, string> = {
  ban: 'Бан',
  unban: 'Снятие бана',
  delete_user: 'Удаление пользователя',
  reset_password: 'Сброс пароля',
  restore_key: 'Восстановление ключа переписки',
  resolve_report: 'Закрытие жалобы',
  mark_official: 'Сообщество отмечено официальным',
  unmark_official: 'Снята отметка «официальное»'
}

// Вкладка «Журнал действий» админки. Данные грузит AdminPage, панель
// только показывает список.
export default function AdminAuditPanel({ audit }: { audit: AuditItem[] | null }) {
  return (
    <>
      {audit === null ? (
        <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
      ) : audit.length === 0 ? (
        <div className="adm-empty">Действий пока нет</div>
      ) : (
        <div className="adm-list">
          {audit.map((a) => (
            <div className="adm-row audit" key={a.id}>
              <div className="adm-meta">
                <div className="adm-name">
                  {ACTION_LABELS[a.action] || a.action}
                  {a.targetName && <span className="adm-rep-target">{a.targetName}</span>}
                </div>
                {a.details && <div className="adm-rep-reason">{a.details}</div>}
                <div className="adm-sub2">
                  {a.adminName} · {formatAgo(a.createdAt)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
