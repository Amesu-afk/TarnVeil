import { useEffect, useMemo, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { api } from '../../lib/net/api'
import { useAppCtx } from '../../app/AppContext'
import type { Community } from '../../app/AppData'
import { formatDayLabel, formatTime } from '../../lib/format'
import { Icon } from '../../components/ui/Icon'
import CmSection from './CmSection'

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

const ACTION_TEXT: Record<string, string> = {
  ban: 'Забанил',
  unban: 'Разбанил',
  kick: 'Кикнул',
  mute: 'Замутил',
  unmute: 'Снял мут',
  change_role: 'Изменил роль',
}

export default function CommunityAudit() {
  const community = useOutletContext<Community>()
  const { token } = useAppCtx()
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false

    setLoading(true)
    setError('')

    api
      .getAuditLog(community.id, token)
      .then((res) => {
        if (cancelled) return
        setLogs(Array.isArray(res) ? res : res.auditLogs || res.logs || [])
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Не удалось загрузить журнал')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [community.id, token])

  const summary = useMemo(() => {
    return logs.reduce(
      (acc, log) => {
        if (log.action === 'ban' || log.action === 'kick' || log.action === 'mute') acc.moderation += 1
        if (log.action === 'change_role') acc.roles += 1
        if (!acc.lastAt || new Date(log.createdAt) > new Date(acc.lastAt)) acc.lastAt = log.createdAt
        return acc
      },
      { moderation: 0, roles: 0, lastAt: '' },
    )
  }, [logs])

  const right = (
    <div>
      <div className="cmu-rp-title">Сводка журнала</div>
      <div className="cmu-rp-card">
        <div className="cmu-rp-row">
          <span>Всего записей</span>
          <b>{logs.length}</b>
        </div>
        <div className="cmu-rp-row">
          <span>Модерация</span>
          <b>{summary.moderation}</b>
        </div>
        <div className="cmu-rp-row">
          <span>Смен ролей</span>
          <b>{summary.roles}</b>
        </div>
        <div className="cmu-rp-row">
          <span>Последняя запись</span>
          <b>{summary.lastAt ? formatTime(summary.lastAt) : '—'}</b>
        </div>
      </div>
      <div className="cmu-rp-card cmu-soon">
        <Icon name="shield" size={16} /> Последние 100 действий модерации и ролей внутри сообщества
      </div>
    </div>
  )

  return (
    <CmSection right={right}>
      <div className="cmu-head">
        <h1>Журнал</h1>
        <p>История действий модерации и изменений ролей в {community.name}</p>
      </div>

      {loading ? (
        <div className="cmu-empty">Загрузка журнала…</div>
      ) : error ? (
        <div className="cmu-empty" style={{ color: 'var(--danger)' }}>
          Ошибка: {error}
        </div>
      ) : logs.length === 0 ? (
        <div className="cmu-empty">Журнал пока пуст</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {logs.map((log) => {
            const isDanger = ['ban', 'kick', 'mute'].includes(log.action)
            const isSuccess = ['unban', 'unmute'].includes(log.action)
            const accent = isDanger ? 'var(--danger)' : isSuccess ? 'var(--success, #43b581)' : 'var(--brand)'
            const iconBg = isDanger
              ? 'rgba(240, 71, 71, 0.1)'
              : isSuccess
                ? 'rgba(67, 181, 129, 0.1)'
                : 'rgba(88, 101, 242, 0.1)'
            const iconName = isDanger ? 'close' : isSuccess ? 'friends' : 'shield'

            return (
              <article
                key={log.id}
                className="cmu-audit-entry"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 16,
                  padding: '16px 20px',
                  background: 'var(--surface)',
                  border: '1px solid var(--line)',
                  borderLeft: `4px solid ${accent}`,
                  borderRadius: 14,
                }}
              >
                <div
                  style={{
                    width: 40,
                    height: 40,
                    flex: 'none',
                    display: 'grid',
                    placeItems: 'center',
                    borderRadius: '50%',
                    background: iconBg,
                    color: accent,
                  }}
                >
                  <Icon name={iconName} size={20} />
                </div>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: log.details ? 6 : 0 }}>
                    <span style={{ fontWeight: 700, color: 'var(--text-bright)' }}>{log.adminName}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>
                      {ACTION_TEXT[log.action] || log.action} пользователя{' '}
                      <span style={{ color: 'var(--text-bright)', fontWeight: 600 }}>{log.targetName || log.targetId}</span>
                    </span>
                  </div>

                  {log.details ? (
                    <div
                      style={{
                        display: 'inline-block',
                        maxWidth: '100%',
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        color: 'var(--text-muted)',
                        fontSize: 'var(--fs-xs)',
                        lineHeight: 1.45,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {log.details}
                    </div>
                  ) : null}
                </div>

                <div style={{ flex: 'none', textAlign: 'right', color: 'var(--text-muted)', fontSize: 12 }}>
                  <div>{formatDayLabel(log.createdAt)}</div>
                  <div>{formatTime(log.createdAt)}</div>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </CmSection>
  )
}
