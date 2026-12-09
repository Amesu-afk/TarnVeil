import { useCallback, useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useAppCtx } from '../app/AppContext'
import { useLastSeenLabel } from '../app/AppData'
import PageShell from '../components/ui/PageShell'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { confirmDialog } from '../components/ui/Dialogs'
import AdminAnnouncementsPanel from './AdminAnnouncementsPanel'
import AdminReportsPanel, { type ReportItem } from './AdminReportsPanel'
import AdminAuditPanel, { type AuditItem } from './AdminAuditPanel'
import AdminCommunitiesPanel from './AdminCommunitiesPanel'
import AdminOverviewPanel from './AdminOverviewPanel'
import AdminUsersPanel, { type AdminUser } from './AdminUsersPanel'
import AdminAccessRecoveryModal from './AdminAccessRecoveryModal'
import { api, type AdminServer } from '../lib/net/api'
import { cx } from '../lib/ui'
import './admin.css'

type Tab = 'overview' | 'users' | 'communities' | 'reports' | 'audit' | 'announcements'

// Админ-панель: единое «пространство» для модерации платформы (только для администратора).
export default function AdminPage() {
  const { user, token } = useAppCtx()
  const lastSeenLabel = useLastSeenLabel()
  const [tab, setTab] = useState<Tab>('overview')
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [usersTotal, setUsersTotal] = useState(0)
  const [usersNextOffset, setUsersNextOffset] = useState<number | null>(null)
  const [usersLoading, setUsersLoading] = useState(false)
  const [keylessCount, setKeylessCount] = useState(0)
  const [bannedCount, setBannedCount] = useState(0)
  const [reports, setReports] = useState<ReportItem[] | null>(null)
  const [audit, setAudit] = useState<AuditItem[] | null>(null)
  // Список сообществ и id того, у которого прямо сейчас переключают отметку «официальное»
  const [adminServers, setAdminServers] = useState<AdminServer[] | null>(null)
  const [officialBusy, setOfficialBusy] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [onlyKeyless, setOnlyKeyless] = useState(false)
  const [err, setErr] = useState('')

  // Цель бана для модалки + её параметры
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null)
  const [banReason, setBanReason] = useState('')
  const [banDays, setBanDays] = useState('0') // '0' = бессрочно
  const [banBusy, setBanBusy] = useState(false)
  // Единая точка входа в восстановление доступа. Раньше кнопок было две, и администратор
  // обязан был сам знать, чем они отличаются, — хотя сброс пароля уже возвращает переписку
  // сам, а отдельный код нужен только там, где сброс не подходит. Теперь выбор делается
  // внутри одного окна и по фактическому состоянию ключей аккаунта.
  const [accessTarget, setAccessTarget] = useState<AdminUser | null>(null)

  const loadUsers = useCallback(
    async (offset = 0, signal?: AbortSignal) => {
      setUsersLoading(true)
      try {
        const result = await api.adminListUsers(
          token,
          { limit: 100, offset, search: q.trim() || undefined, keyless: onlyKeyless },
          signal
        )
        const page = result.users as AdminUser[]
        setUsers((prev) =>
          offset === 0 ? page : [...(prev ?? []), ...page.filter((u) => !(prev ?? []).some((p) => p.id === u.id))]
        )
        setUsersTotal(Number(result.total) || page.length)
        setUsersNextOffset(result.nextOffset ?? null)
        setKeylessCount(Number(result.keylessCount) || 0)
        setBannedCount(Number(result.bannedCount) || 0)
      } catch (error) {
        if (signal?.aborted) return
        setErr(error instanceof Error ? error.message : 'Не удалось загрузить пользователей')
      } finally {
        if (!signal?.aborted) setUsersLoading(false)
      }
    },
    [token, q, onlyKeyless]
  )

  useEffect(() => {
    if (!user.isAdmin) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void loadUsers(0, controller.signal)
    }, q.trim() ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [user.isAdmin, loadUsers, q])

  useEffect(() => {
    if (!user.isAdmin) return
    void (async () => {
      try {
      const [r, a, srv] = await Promise.all([
          api.adminListReports(token),
          api.adminAuditLog(token),
          api.adminListServers(token)
        ])
        setReports(r.reports)
        setAudit(a.actions)
        setAdminServers(srv.servers)
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Не удалось загрузить данные')
      }
    })()
  }, [token, user.isAdmin])


  async function doBan() {
    if (!banTarget || banBusy) return
    setBanBusy(true)
    setErr('')
    try {
      const days = Number(banDays) > 0 ? Number(banDays) : null
      const res = await api.adminBanUser(banTarget.id, banReason.trim(), days, token)
      const until: string | null = res.bannedUntil ?? null
      setUsers(
        (prev) =>
          prev?.map((u) =>
            u.id === banTarget.id
              ? { ...u, bannedAt: new Date().toISOString(), bannedUntil: until, bannedReason: banReason.trim() || null }
              : u
          ) ?? null
      )
      setBanTarget(null)
      setBanReason('')
      setBanDays('0')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось забанить')
    } finally {
      setBanBusy(false)
    }
  }

  // Отметка «официальное» — единственная на всю платформу: сервер снимает её с остальных,
  // и локальный список обязан отразить это сразу, иначе в таблице окажется два «официальных».
  async function toggleOfficial(s: AdminServer) {
    if (officialBusy) return
    setOfficialBusy(s.id)
    setErr('')
    try {
      const next = !s.isOfficial
      await api.adminSetServerOfficial(s.id, next, token)
      setAdminServers((prev) => prev?.map((x) => ({ ...x, isOfficial: x.id === s.id ? next : false })) ?? null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось изменить отметку')
    } finally {
      setOfficialBusy(null)
    }
  }

  async function doUnban(u: AdminUser) {
    setErr('')
    try {
      await api.adminUnbanUser(u.id, token)
      setUsers(
        (prev) =>
          prev?.map((x) => (x.id === u.id ? { ...x, bannedAt: null, bannedUntil: null, bannedReason: null } : x)) ?? null
      )
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось снять бан')
    }
  }





  // Не админ — на главную (на случай прямого захода по /#/admin).
  //
  // Выход обязан стоять НИЖЕ всех хуков. Раньше он был сразу после загрузки данных,
  // а два useEffect объявлялись после него: пока прав хватало, рендер шёл по полному
  // списку хуков, но в момент снятия прав на живой странице React получал на два хука
  // меньше и падал с «Rendered fewer hooks than expected» — вместо перехода на главную
  // пользователь увидел бы сломанный экран. Сами эффекты ниже безопасны и без прав:
  // они завязаны на accessTarget/recoverBackup, а те у неадмина пусты.
  if (!user.isAdmin) return <Navigate to="/" replace />






  async function doDelete(u: AdminUser) {
    if (!(await confirmDialog({
      title: 'Удалить пользователя?',
      message: `«${u.displayName || u.username}» со всеми данными. Это необратимо.`,
      confirmLabel: 'Удалить',
      danger: true
    }))) return
    setErr('')
    try {
      await api.adminDeleteUser(u.id, token)
      setUsers((prev) => prev?.filter((x) => x.id !== u.id) ?? null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось удалить')
    }
  }

  async function doResolve(id: string) {
    setErr('')
    try {
      await api.adminResolveReport(id, token)
      setReports((prev) => prev?.filter((r) => r.id !== id) ?? null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось закрыть жалобу')
    }
  }

  const openReports = reports?.length ?? 0

  return (
    <PageShell centerClassName="adm-center">
      <div className="adm-wrap">
        <div className="adm-head">
          <div>
            <h1 className="adm-title">
              <Icon name="shield" size={22} /> Админ-панель
            </h1>
            <div className="adm-sub">Модерация платформы — только для администратора</div>
          </div>
          <div className="adm-stats">
            <span className="adm-stat">
              <b>{users === null ? '—' : usersTotal}</b> польз.
            </span>
            <span className="adm-stat danger">
              <b>{bannedCount}</b> в бане
            </span>
            <span className="adm-stat warn">
              <b>{openReports}</b> жалоб
            </span>
          </div>
        </div>

        {/* На телефоне лента листается вбок: нажатую вкладку, обрезанную краем, докручиваем в вид */}
        <div
          className="adm-tabs"
          onClick={(e) =>
            (e.target as HTMLElement)
              .closest('.adm-tab')
              ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
          }
        >
          <button className={cx('adm-tab', tab === 'overview' && 'active')} onClick={() => setTab('overview')}>
            Дашборд
          </button>
          <button className={cx('adm-tab', tab === 'users' && 'active')} onClick={() => setTab('users')}>
            Пользователи
          </button>
          <button className={cx('adm-tab', tab === 'communities' && 'active')} onClick={() => setTab('communities')}>
            Сообщества
          </button>
          <button className={cx('adm-tab', tab === 'reports' && 'active')} onClick={() => setTab('reports')}>
            Жалобы {openReports > 0 && <span className="adm-tab-badge">{openReports}</span>}
          </button>
          <button className={cx('adm-tab', tab === 'audit' && 'active')} onClick={() => setTab('audit')}>
            Журнал
          </button>
          <button className={cx('adm-tab', tab === 'announcements' && 'active')} onClick={() => setTab('announcements')}>
            Что нового
          </button>
        </div>

        {err && <div className="adm-err">{err}</div>}

        {/* --- Дашборд --- */}
        {tab === 'overview' && <AdminOverviewPanel onError={setErr} />}

        {tab === 'users' && (
          <AdminUsersPanel
            users={users}
            q={q}
            onQueryChange={setQ}
            onlyKeyless={onlyKeyless}
            onToggleKeyless={() => setOnlyKeyless((v) => !v)}
            keylessCount={keylessCount}
            usersNextOffset={usersNextOffset}
            usersLoading={usersLoading}
            onLoadMore={() => void loadUsers(usersNextOffset ?? 0)}
            onBan={setBanTarget}
            onUnban={(u) => void doUnban(u)}
            onDelete={(u) => void doDelete(u)}
            onOpenAccess={setAccessTarget}
            lastSeenLabel={lastSeenLabel}
          />
        )}

        {/* --- Сообщества: отметка «официальное» для экрана первого входа --- */}
        {tab === 'communities' && (
          <AdminCommunitiesPanel servers={adminServers} officialBusy={officialBusy} onToggleOfficial={toggleOfficial} />
        )}

        {/* --- Жалобы --- */}
        {tab === 'reports' && <AdminReportsPanel reports={reports} onResolve={doResolve} />}

        {/* --- Журнал действий --- */}
        {tab === 'audit' && <AdminAuditPanel audit={audit} />}

        {/* --- Что нового (объявления при деплое) --- */}
        {tab === 'announcements' && <AdminAnnouncementsPanel />}
      </div>

      {/* --- Модалка бана --- */}
      {banTarget && (
        <Modal title={`Бан · ${banTarget.displayName || banTarget.username}`} onClose={() => setBanTarget(null)} width={420}>
          <div className="adm-banform">
            <label className="adm-label">Причина (увидит пользователь при входе)</label>
            <input
              className="set-input"
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              placeholder="Например: спам, оскорбления…"
              maxLength={200}
            />
            <label className="adm-label">Срок</label>
            <select className="settings-select" value={banDays} onChange={(e) => setBanDays(e.target.value)}>
              <option value="1">1 день</option>
              <option value="7">7 дней</option>
              <option value="30">30 дней</option>
              <option value="0">Бессрочно</option>
            </select>
            <div className="adm-banform-actions">
              <button className="ghost-btn" onClick={() => setBanTarget(null)} disabled={banBusy}>
                Отмена
              </button>
              <button className="btn-danger" onClick={doBan} disabled={banBusy}>
                {banBusy ? 'Бан…' : 'Забанить'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {accessTarget && (
        <AdminAccessRecoveryModal
          target={accessTarget}
          onClose={() => setAccessTarget(null)}
          onUserReset={(id) =>
            setUsers((prev) => prev?.map((item) => (item.id === id ? { ...item, mustChangePassword: true } : item)) ?? null)}
          onAuditEntry={(entry) => setAudit((prev) => [entry, ...(prev ?? [])])}
        />
      )}
    </PageShell>
  )
}
