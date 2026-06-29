import { useEffect, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { api } from '../../lib/api'
import { useAppCtx } from '../../app/AppContext'
import { formatTime, formatDayLabel } from '../../lib/format'
import { Icon } from '../../components/ui/Icon'

interface AuditLog {
  id: string
  adminName: string
  action: string
  targetType: string
  targetId: string
  targetName: string | null
  details: string
  createdAt: string
}

export default function CommunityAudit() {
  const community = useOutletContext<any>()
  const { token } = useAppCtx()
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api.getAuditLog(community.id, token)
      .then(res => {
        setLogs(Array.isArray(res) ? res : res.auditLogs || res.logs || [])
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false))
  }, [community.id, token])

  if (loading) return <div style={{ padding: 20, color: 'var(--text-muted)' }}>Загрузка журнала…</div>
  if (error) return <div style={{ padding: 20, color: 'var(--red)' }}>Ошибка: {error}</div>

  return (
    <div style={{ padding: 20, maxWidth: 800 }}>
      <h2 style={{ margin: '0 0 20px', fontSize: 24, fontWeight: 600 }}>Журнал аудита</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {logs.length === 0 ? (
          <div style={{ color: 'var(--text-muted)' }}>Журнал пуст</div>
        ) : (
          logs.map(log => {
            const isDanger = ['ban', 'kick', 'mute'].includes(log.action)
            const isSuccess = ['unban', 'unmute'].includes(log.action)
            let iconName = 'shield'
            if (log.action === 'ban' || log.action === 'kick' || log.action === 'mute') iconName = 'close'
            if (isSuccess) iconName = 'friends'
            
            const actionText: Record<string, string> = {
              ban: 'Забанил',
              unban: 'Разбанил',
              kick: 'Кикнул',
              mute: 'Замутил',
              unmute: 'Снял мут',
              change_role: 'Изменил роль'
            }

            return (
              <div key={log.id} style={{
                background: 'var(--bg-3)',
                borderRadius: 12,
                padding: '16px 20px',
                borderLeft: `4px solid ${isDanger ? 'var(--danger)' : isSuccess ? 'var(--success, #43b581)' : 'var(--brand)'}`,
                display: 'flex',
                gap: 16,
                alignItems: 'center'
              }}>
                <div style={{
                  width: 40, height: 40, borderRadius: '50%', 
                  background: isDanger ? 'rgba(240,71,71,0.1)' : isSuccess ? 'rgba(67,181,129,0.1)' : 'rgba(88,101,242,0.1)',
                  color: isDanger ? 'var(--danger)' : isSuccess ? 'var(--success, #43b581)' : 'var(--brand)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  <Icon name={iconName} size={20} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-bright)' }}>{log.adminName}</span>
                    <span style={{ fontSize: 14, color: 'var(--text-muted)' }}>
                      {actionText[log.action] || log.action} пользователя <span style={{ fontWeight: 500, color: 'var(--text-bright)' }}>{log.targetName || log.targetId}</span>
                    </span>
                  </div>
                  {log.details && (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', background: 'var(--bg-4)', padding: '6px 10px', borderRadius: 6, display: 'inline-block' }}>
                      {log.details}
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'right' }}>
                  <div>{formatDayLabel(log.createdAt)}</div>
                  <div>{formatTime(log.createdAt)}</div>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
