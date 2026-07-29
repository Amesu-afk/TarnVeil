import { useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import PageShell from '../components/ui/PageShell'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { api } from '../lib/api'
import { rewrapEscrowedKey } from '../lib/e2ee'
import { escrowStoreAvailable, forgetEscrowKey, loadEscrowKey, saveEscrowKey } from '../lib/escrowStore'
import { cx } from '../lib/ui'
import { formatAgo, formatSize, plural } from '../lib/format'
import './admin.css'

interface AdminUser {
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
  _count?: { messages: number; ownedServers: number; memberships: number }
}

interface ReportTarget {
  id: string
  username: string
  displayName?: string | null
}
interface ReportItem {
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

interface AuditItem {
  id: string
  adminName: string
  action: string
  targetType: string
  targetId: string
  targetName?: string | null
  details: string
  createdAt: string
}

interface AnnouncementItem {
  id: string
  title: string
  body: string
  createdAt: string
  createdBy: string
}

interface AdminSystem {
  cpu: { percent: number; cores: number; load1: number; load5: number; load15: number }
  memory: { total: number; available: number; used: number }
  disk: { total: number; free: number; used: number } | null
  storage: { dbBytes: number | null; uploadsBytes: number | null; uploadsFiles: number | null }
  // null — папки бэкапов нет (дев-запуск); внутри поля null, если такого файла ещё не было
  backups: {
    db: { at: string; bytes: number } | null
    files: { at: string; bytes: number } | null
    count: number
    totalBytes: number
  } | null
  process: { rss: number; heapUsed: number; uptimeSec: number; node: string }
  host: { uptimeSec: number; platform: string; arch: string; hostname: string }
  online: { foreground: number; connected: number; sockets: number }
}

interface AdminStats {
  totals: { users: number; servers: number; channels: number; messages: number; dms: number; discussions: number; posts: number; events: number }
  usersNew7: number
  usersNew30: number
  messages7: number
  activeDay: number
  activeWeek: number
  bannedActive: number
  reportsOpen: number
  signups: { date: string; count: number }[]
  topServers: { id: string; name: string; members: number; channels: number }[]
  topUsers: { id: string; username: string; displayName?: string | null; messages: number }[]
}

const nf = new Intl.NumberFormat('ru-RU')

const REPORT_LABELS: Record<string, string> = {
  user: 'Пользователь',
  message: 'Сообщение',
  dm: 'Личное сообщение',
  discussion: 'Обсуждение',
  post: 'Пост в обсуждении'
}
const ACTION_LABELS: Record<string, string> = {
  ban: 'Бан',
  unban: 'Снятие бана',
  delete_user: 'Удаление пользователя',
  reset_password: 'Сброс пароля',
  restore_key: 'Восстановление ключа переписки',
  resolve_report: 'Закрытие жалобы'
}

function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%_-'
  const random = crypto.getRandomValues(new Uint32Array(16))
  return Array.from(random, (value) => alphabet[value % alphabet.length]).join('')
}

// Активен ли бан (срок не истёк или бессрочный) — то же правило, что на сервере.
function banActive(u: AdminUser): boolean {
  if (!u.bannedAt) return false
  if (!u.bannedUntil) return true
  return new Date(u.bannedUntil).getTime() > Date.now()
}

// Аптайм: «3 д 4 ч» / «5 ч 12 мин» / «8 мин».
function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  if (d > 0) return `${d} д ${h} ч`
  if (h > 0) return `${h} ч ${m} мин`
  return `${m} мин`
}

// Метрика с полоской загрузки: зелёная до 70%, жёлтая до 90%, дальше красная.
function SysGauge({ label, percent, value, sub }: { label: string; percent: number; value: string; sub?: string }) {
  const pct = Math.min(100, Math.max(0, percent))
  const level = pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok'
  return (
    <div className="adm-sys-item">
      <div className="adm-sys-row">
        <span className="adm-sys-label">{label}</span>
        <span className="adm-sys-val">{value}</span>
      </div>
      <div className="adm-sys-bar">
        <div className={cx('adm-sys-fill', level)} style={{ width: `${pct}%` }} />
      </div>
      {sub && <div className="adm-sys-sub">{sub}</div>}
    </div>
  )
}

// Метрика без полоски — просто значение с подписью. level красит значение, когда
// само число уже плохая новость (протухший бэкап).
function SysStat({
  label,
  value,
  sub,
  level
}: {
  label: string
  value: string
  sub?: string
  level?: 'warn' | 'crit'
}) {
  return (
    <div className="adm-sys-item">
      <div className="adm-sys-row">
        <span className="adm-sys-label">{label}</span>
        <span className={cx('adm-sys-val', level)}>{value}</span>
      </div>
      {sub && <div className="adm-sys-sub">{sub}</div>}
    </div>
  )
}

// Бэкап снимается раз в сутки в 4:00 МСК. К 30 часам без свежей копии cron уже точно
// пропустил прогон (жёлтый), к 48 — пропущено двое суток подряд (красный). Нет файла
// вообще — сразу красный: бэкапов просто нет.
function backupLevel(at: string | null | undefined): 'warn' | 'crit' | undefined {
  if (!at) return 'crit'
  const hours = (Date.now() - Date.parse(at)) / 3600000
  if (hours > 48) return 'crit'
  if (hours > 30) return 'warn'
  return undefined
}

type Tab = 'overview' | 'users' | 'reports' | 'audit' | 'announcements'

// Админ-панель: единое «пространство» для модерации платформы (только для администратора).
export default function AdminPage() {
  const { user, token } = useAppCtx()
  const { lastSeenLabel } = useAppData()
  const [tab, setTab] = useState<Tab>('overview')
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [sys, setSys] = useState<AdminSystem | null>(null)
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [reports, setReports] = useState<ReportItem[] | null>(null)
  const [audit, setAudit] = useState<AuditItem[] | null>(null)
  const [announcements, setAnnouncements] = useState<AnnouncementItem[] | null>(null)
  const [annTitle, setAnnTitle] = useState('')
  const [annBody, setAnnBody] = useState('')
  const [annBusy, setAnnBusy] = useState(false)
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')

  // Цель бана для модалки + её параметры
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null)
  const [banReason, setBanReason] = useState('')
  const [banDays, setBanDays] = useState('0') // '0' = бессрочно
  const [banBusy, setBanBusy] = useState(false)
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null)
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetDone, setResetDone] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetCopied, setResetCopied] = useState(false)
  const [resetMediaPending, setResetMediaPending] = useState(false)
  // Закрытая половина ключа восстановления. Живёт ТОЛЬКО в этом состоянии, на сервер
  // не уходит и в localStorage не сохраняется — администратор вставляет её на время сброса.
  const [escrowKey, setEscrowKey] = useState('')
  const [keyRestore, setKeyRestore] = useState<'none' | 'done' | 'skipped' | 'failed'>('none')
  const [keyRestoreError, setKeyRestoreError] = useState('')
  // Ключ можно запомнить только там, где оболочка шифрует хранимое средствами ОС
  // (Electron/Tauri). В вебе такого моста нет — тогда ключ живёт до перезагрузки вкладки.
  const [escrowCanStore, setEscrowCanStore] = useState(false)
  const [escrowRemember, setEscrowRemember] = useState(false)
  const [escrowStored, setEscrowStored] = useState(false)
  const [escrowFileName, setEscrowFileName] = useState('')
  const escrowFileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!user.isAdmin) return
    ;(async () => {
      try {
        const [u, r, a, s, an] = await Promise.all([
          api.adminListUsers(token),
          api.adminListReports(token),
          api.adminAuditLog(token),
          api.adminStats(token),
          api.listAnnouncements(token)
        ])
        setUsers(u.users)
        setReports(r.reports)
        setAudit(a.actions)
        setStats(s)
        setAnnouncements(an.announcements)
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Не удалось загрузить данные')
      }
    })()
  }, [token, user.isAdmin])

  // Живые показатели сервера: опрашиваем каждые 15 с, пока открыт дашборд.
  useEffect(() => {
    if (!user.isAdmin || tab !== 'overview') return
    let active = true
    const load = () => {
      api.adminSystem(token).then((s) => {
        if (active) setSys(s)
      }).catch(() => {})
    }
    load()
    const timer = setInterval(load, 15000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [token, user.isAdmin, tab])

  // Не админ — на главную (на случай прямого захода по /#/admin)
  if (!user.isAdmin) return <Navigate to="/" replace />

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

  function openPasswordReset(target: AdminUser) {
    setResetTarget(target)
    setTemporaryPassword(generateTemporaryPassword())
    setResetDone(false)
    setResetError('')
    setResetCopied(false)
    setResetMediaPending(false)
  }

  // Ключ подставляется сам, если он сохранён на этом устройстве: администратор
  // выбирает файл один раз, а не на каждый сброс.
  useEffect(() => {
    if (!resetTarget) return
    let cancelled = false
    ;(async () => {
      const canStore = await escrowStoreAvailable()
      if (cancelled) return
      setEscrowCanStore(canStore)
      const saved = await loadEscrowKey()
      if (cancelled || !saved) return
      setEscrowKey(saved)
      setEscrowStored(true)
      setEscrowRemember(true)
      setEscrowFileName('сохранён на этом устройстве')
    })()
    return () => { cancelled = true }
  }, [resetTarget])

  async function pickEscrowFile(file: File | null) {
    if (!file) return
    const text = (await file.text()).trim()
    if (!text || !/^[A-Za-z0-9+/=s]+$/.test(text)) {
      setResetError('Это не похоже на файл ключа восстановления')
      return
    }
    setResetError('')
    setEscrowKey(text)
    setEscrowFileName(file.name)
  }

  async function dropStoredEscrowKey() {
    await forgetEscrowKey()
    setEscrowKey('')
    setEscrowStored(false)
    setEscrowRemember(false)
    setEscrowFileName('')
  }

  function closePasswordReset() {
    if (resetBusy) return
    setResetTarget(null)
    setTemporaryPassword('')
    setResetDone(false)
    setResetError('')
    setResetCopied(false)
    setResetMediaPending(false)
    // Ключ не оставляем в памяти дольше одного сброса — кроме случая, когда он
    // сохранён на устройстве: там он и так лежит под шифрованием ОС.
    if (!escrowStored) {
      setEscrowKey('')
      setEscrowFileName('')
    }
    setKeyRestore('none')
    setKeyRestoreError('')
  }

  async function doResetPassword() {
    if (!resetTarget || resetBusy || resetDone) return
    if (temporaryPassword.length < 6) {
      setResetError('Временный пароль — минимум 6 символов')
      return
    }
    if (new TextEncoder().encode(temporaryPassword).length > 72) {
      setResetError('Временный пароль слишком длинный (максимум 72 байта)')
      return
    }

    setResetBusy(true)
    setResetError('')
    try {
      const result = await api.adminResetPassword(resetTarget.id, temporaryPassword, token)
      setUsers(
        (previous) =>
          previous?.map((item) =>
            item.id === resetTarget.id ? { ...item, mustChangePassword: true } : item
          ) ?? null
      )
      if (result.audit) setAudit((previous) => [result.audit, ...(previous ?? [])])
      setResetMediaPending(!!result.mediaRevocationPending)
      setResetDone(true)

      // Возврат прежней переписки. Расшифровка идёт ЗДЕСЬ, в браузере администратора:
      // закрытая половина ключа на сервер не отправляется. Сбой на этом шаге не
      // отменяет сам сброс — пароль уже выдан, человек войдёт в аккаунт в любом случае.
      if (!result.escrowEncPrivKey) {
        setKeyRestore('skipped')
        setKeyRestoreError('У пользователя нет резервной копии ключа — прежняя переписка откроется только на его прежнем устройстве или по коду восстановления.')
      } else if (!escrowKey.trim()) {
        setKeyRestore('skipped')
        setKeyRestoreError('Ключ восстановления не введён — прежняя переписка останется недоступной на новых устройствах.')
      } else {
        try {
          const rewrapped = await rewrapEscrowedKey(escrowKey.trim(), result.escrowEncPrivKey, temporaryPassword)
          const restore = await api.adminRestoreKey(resetTarget.id, rewrapped, token)
          if (restore.audit) setAudit((previous) => [restore.audit, ...(previous ?? [])])
          setKeyRestore('done')
          if (escrowRemember && !escrowStored) {
            const saved = await saveEscrowKey(escrowKey.trim())
            setEscrowStored(saved)
            if (saved) setEscrowFileName('сохранён на этом устройстве')
          }
        } catch (keyFailure) {
          setKeyRestore('failed')
          setKeyRestoreError(keyFailure instanceof Error ? keyFailure.message : 'Не удалось восстановить ключ переписки')
        }
      }
    } catch (resetFailure) {
      setResetError(resetFailure instanceof Error ? resetFailure.message : 'Не удалось сбросить пароль')
    } finally {
      setResetBusy(false)
    }
  }

  async function copyTemporaryPassword() {
    try {
      await navigator.clipboard.writeText(temporaryPassword)
      setResetCopied(true)
      window.setTimeout(() => setResetCopied(false), 1800)
    } catch {
      setResetError('Не удалось скопировать. Выделите пароль и скопируйте вручную.')
    }
  }

  async function doDelete(u: AdminUser) {
    if (!window.confirm(`Удалить «${u.displayName || u.username}» со всеми данными? Это необратимо.`)) return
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

  // Опубликовать «что нового» — сразу уходит всем подключённым в колокольчик уведомлений.
  async function doPublishAnnouncement() {
    if (annBusy || !annTitle.trim() || !annBody.trim()) return
    setAnnBusy(true)
    setErr('')
    try {
      const res = await api.adminCreateAnnouncement(annTitle.trim(), annBody.trim(), token)
      setAnnouncements((prev) => [res.announcement, ...(prev ?? [])])
      setAnnTitle('')
      setAnnBody('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось опубликовать')
    } finally {
      setAnnBusy(false)
    }
  }
  async function doDeleteAnnouncement(id: string) {
    if (!window.confirm('Удалить это объявление?')) return
    setErr('')
    try {
      await api.adminDeleteAnnouncement(id, token)
      setAnnouncements((prev) => prev?.filter((a) => a.id !== id) ?? null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось удалить')
    }
  }

  const ql = q.trim().toLowerCase()
  const shownUsers = (users ?? []).filter(
    (u) => !ql || u.username.toLowerCase().includes(ql) || (u.displayName ?? '').toLowerCase().includes(ql)
  )
  const bannedCount = (users ?? []).filter(banActive).length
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
              <b>{users?.length ?? '—'}</b> польз.
            </span>
            <span className="adm-stat danger">
              <b>{bannedCount}</b> в бане
            </span>
            <span className="adm-stat warn">
              <b>{openReports}</b> жалоб
            </span>
          </div>
        </div>

        <div className="adm-tabs">
          <button className={cx('adm-tab', tab === 'overview' && 'active')} onClick={() => setTab('overview')}>
            Дашборд
          </button>
          <button className={cx('adm-tab', tab === 'users' && 'active')} onClick={() => setTab('users')}>
            Пользователи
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
        {tab === 'overview' && (
          <>
            {stats === null ? (
              <div className="adm-empty">Загрузка…</div>
            ) : (
              <div className="adm-dash">
                <div className="adm-dash-grid">
                  <div className="adm-metric">
                    <div className="adm-metric-label">Пользователей</div>
                    <div className="adm-metric-val">{nf.format(stats.totals.users)}</div>
                    <div className="adm-metric-sub">+{stats.usersNew7} за неделю · +{stats.usersNew30} за месяц</div>
                  </div>
                  <div className="adm-metric good">
                    <div className="adm-metric-label">Активны за сутки</div>
                    <div className="adm-metric-val">{nf.format(stats.activeDay)}</div>
                    <div className="adm-metric-sub">{stats.activeWeek} за неделю</div>
                  </div>
                  <div className="adm-metric">
                    <div className="adm-metric-label">Сообщений</div>
                    <div className="adm-metric-val">{nf.format(stats.totals.messages)}</div>
                    <div className="adm-metric-sub">+{nf.format(stats.messages7)} за неделю</div>
                  </div>
                  <div className="adm-metric">
                    <div className="adm-metric-label">Сообществ</div>
                    <div className="adm-metric-val">{nf.format(stats.totals.servers)}</div>
                    <div className="adm-metric-sub">
                      {stats.totals.channels} {plural(stats.totals.channels, 'канал', 'канала', 'каналов')}
                    </div>
                  </div>
                  <div className="adm-metric">
                    <div className="adm-metric-label">Личных сообщений</div>
                    <div className="adm-metric-val">{nf.format(stats.totals.dms)}</div>
                    <div className="adm-metric-sub">переписки 1-на-1</div>
                  </div>
                  <div className="adm-metric">
                    <div className="adm-metric-label">Обсуждений</div>
                    <div className="adm-metric-val">{nf.format(stats.totals.discussions)}</div>
                    <div className="adm-metric-sub">
                      {nf.format(stats.totals.posts)} {plural(stats.totals.posts, 'пост', 'поста', 'постов')}
                    </div>
                  </div>
                  <div className={cx('adm-metric', stats.bannedActive > 0 && 'danger')}>
                    <div className="adm-metric-label">В бане</div>
                    <div className="adm-metric-val">{nf.format(stats.bannedActive)}</div>
                    <div className="adm-metric-sub">активных блокировок</div>
                  </div>
                  <div className={cx('adm-metric', stats.reportsOpen > 0 && 'warn')}>
                    <div className="adm-metric-label">Открытых жалоб</div>
                    <div className="adm-metric-val">{nf.format(stats.reportsOpen)}</div>
                    <div className="adm-metric-sub">ждут разбора</div>
                  </div>
                </div>

                {/* Живое здоровье машины: CPU/память/диск/онлайн, обновляется раз в 15 с */}
                <div className="adm-dash-card">
                  <h3 className="adm-dash-h">Сервер</h3>
                  {sys === null ? (
                    <div className="adm-dash-empty">Загрузка…</div>
                  ) : (
                    <div className="adm-sys-grid">
                      <SysGauge
                        label="Процессор"
                        percent={sys.cpu.percent}
                        value={`${Math.round(sys.cpu.percent)}%`}
                        sub={`load ${sys.cpu.load1} / ${sys.cpu.load5} / ${sys.cpu.load15} · ${sys.cpu.cores} ${plural(sys.cpu.cores, 'ядро', 'ядра', 'ядер')}`}
                      />
                      <SysGauge
                        label="Память"
                        percent={(sys.memory.used / Math.max(1, sys.memory.total)) * 100}
                        value={`${formatSize(sys.memory.used)} из ${formatSize(sys.memory.total)}`}
                        sub={`доступно ${formatSize(sys.memory.available)}`}
                      />
                      {sys.disk && (
                        <SysGauge
                          label="Диск"
                          percent={(sys.disk.used / Math.max(1, sys.disk.total)) * 100}
                          value={`${formatSize(sys.disk.used)} из ${formatSize(sys.disk.total)}`}
                          sub={`свободно ${formatSize(sys.disk.free)}`}
                        />
                      )}
                      <SysStat
                        label="Онлайн сейчас"
                        value={nf.format(sys.online.foreground)}
                        sub={`${sys.online.connected} на связи · ${sys.online.sockets} ${plural(sys.online.sockets, 'соединение', 'соединения', 'соединений')}`}
                      />
                      <SysStat
                        label="Аптайм приложения"
                        value={formatUptime(sys.process.uptimeSec)}
                        sub={`машина: ${formatUptime(sys.host.uptimeSec)}`}
                      />
                      <SysStat
                        label="Процесс Node"
                        value={formatSize(sys.process.rss)}
                        sub={`heap ${formatSize(sys.process.heapUsed)} · ${sys.process.node}`}
                      />
                      <SysStat
                        label="База данных"
                        value={sys.storage.dbBytes !== null ? formatSize(sys.storage.dbBytes) : '—'}
                        sub="PostgreSQL"
                      />
                      <SysStat
                        label="Вложения"
                        value={sys.storage.uploadsBytes !== null ? formatSize(sys.storage.uploadsBytes) : '—'}
                        sub={
                          sys.storage.uploadsFiles !== null
                            ? `${nf.format(sys.storage.uploadsFiles)} ${plural(sys.storage.uploadsFiles, 'файл', 'файла', 'файлов')}`
                            : undefined
                        }
                      />
                      {/* Бэкапы: cron на сервере пишет их молча, и до сих пор узнать,
                          что он перестал отрабатывать, можно было только по ssh. */}
                      {sys.backups && (
                        <>
                          <SysStat
                            label="Бэкап базы"
                            value={sys.backups.db ? formatAgo(sys.backups.db.at) : 'нет'}
                            level={backupLevel(sys.backups.db?.at)}
                            sub={
                              sys.backups.db
                                ? `${formatSize(sys.backups.db.bytes)} · всего ${nf.format(sys.backups.count)} ${plural(sys.backups.count, 'копия', 'копии', 'копий')}, ${formatSize(sys.backups.totalBytes)}`
                                : 'дампов ещё не было'
                            }
                          />
                          <SysStat
                            label="Бэкап файлов"
                            value={sys.backups.files ? formatAgo(sys.backups.files.at) : 'нет'}
                            level={backupLevel(sys.backups.files?.at)}
                            sub={sys.backups.files ? formatSize(sys.backups.files.bytes) : 'архивов ещё не было'}
                          />
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="adm-dash-card">
                  <h3 className="adm-dash-h">Регистрации за 14 дней</h3>
                  {(() => {
                    const max = Math.max(1, ...stats.signups.map((d) => d.count))
                    return (
                      <div className="adm-dash-chart">
                        {stats.signups.map((d) => {
                          const [, m, day] = d.date.split('-')
                          return (
                            <div className="adm-dash-col" key={d.date} title={`${day}.${m} · ${d.count} рег.`}>
                              <div className="adm-dash-barwrap">
                                <div className="adm-dash-bar" style={{ height: `${(d.count / max) * 100}%` }}>
                                  {d.count > 0 && <span className="adm-dash-barval">{d.count}</span>}
                                </div>
                              </div>
                              <span className="adm-dash-barx">{Number(day)}</span>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })()}
                </div>

                <div className="adm-dash-cols">
                  <div className="adm-dash-card">
                    <h3 className="adm-dash-h">Топ сообществ</h3>
                    {stats.topServers.length === 0 ? (
                      <div className="adm-dash-empty">Пока пусто</div>
                    ) : (
                      <ol className="adm-dash-top">
                        {stats.topServers.map((s, i) => (
                          <li className="adm-dash-toprow" key={s.id}>
                            <span className="adm-dash-rank">{i + 1}</span>
                            <span className="adm-dash-topname">{s.name}</span>
                            <span className="adm-dash-topval">
                              {s.members} {plural(s.members, 'участник', 'участника', 'участников')}
                            </span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                  <div className="adm-dash-card">
                    <h3 className="adm-dash-h">Топ по сообщениям</h3>
                    {stats.topUsers.length === 0 ? (
                      <div className="adm-dash-empty">Пока пусто</div>
                    ) : (
                      <ol className="adm-dash-top">
                        {stats.topUsers.map((u, i) => (
                          <li className="adm-dash-toprow" key={u.id}>
                            <span className="adm-dash-rank">{i + 1}</span>
                            <span className="adm-dash-topname">{u.displayName || u.username}</span>
                            <span className="adm-dash-topval">{nf.format(u.messages)}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* --- Пользователи --- */}
        {tab === 'users' && (
          <>
            <div className="adm-toolbar">
              <div className="adm-search">
                <Icon name="search" size={18} />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по имени или логину" />
              </div>
            </div>
            {users === null ? (
              <div className="adm-empty">Загрузка…</div>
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
                          <button className="ghost-btn small" onClick={() => openPasswordReset(u)}>
                            Сбросить пароль
                          </button>
                          {banned ? (
                            <button className="ghost-btn small" onClick={() => doUnban(u)}>
                              Разбанить
                            </button>
                          ) : (
                            <button className="ghost-btn small" onClick={() => setBanTarget(u)}>
                              Бан
                            </button>
                          )}
                          <button className="btn-danger small" onClick={() => doDelete(u)}>
                            Удалить
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}

        {/* --- Жалобы --- */}
        {tab === 'reports' && (
          <>
            {reports === null ? (
              <div className="adm-empty">Загрузка…</div>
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
                      <button className="primary small" onClick={() => doResolve(r.id)}>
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
        )}

        {/* --- Журнал действий --- */}
        {tab === 'audit' && (
          <>
            {audit === null ? (
              <div className="adm-empty">Загрузка…</div>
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
        )}

        {/* --- Что нового (объявления при деплое) --- */}
        {tab === 'announcements' && (
          <>
            <div className="adm-announce-form">
              <label className="adm-label">Заголовок</label>
              <input
                value={annTitle}
                onChange={(e) => setAnnTitle(e.target.value)}
                placeholder="Например: Пространственные комнаты"
                maxLength={100}
              />
              <label className="adm-label">Что изменилось</label>
              <textarea
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
                placeholder={'Коротко, по пунктам — увидят все пользователи в колокольчике:\n· добавили…\n· починили…'}
                rows={4}
                maxLength={2000}
              />
              <div className="adm-announce-form-actions">
                <button
                  className="primary small"
                  onClick={doPublishAnnouncement}
                  disabled={annBusy || !annTitle.trim() || !annBody.trim()}
                >
                  {annBusy ? 'Публикуем…' : 'Опубликовать'}
                </button>
              </div>
            </div>

            {announcements === null ? (
              <div className="adm-empty">Загрузка…</div>
            ) : announcements.length === 0 ? (
              <div className="adm-empty">Объявлений пока нет</div>
            ) : (
              <div className="adm-list">
                {announcements.map((a) => (
                  <div className="adm-row" key={a.id}>
                    <div className="adm-meta">
                      <div className="adm-name">{a.title}</div>
                      <div className="adm-announce-body">{a.body}</div>
                      <div className="adm-sub2">
                        {a.createdBy} · {formatAgo(a.createdAt)}
                      </div>
                    </div>
                    <div className="adm-actions">
                      <button className="btn-danger small" onClick={() => doDeleteAnnouncement(a.id)}>
                        Удалить
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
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

      {resetTarget && (
        <Modal
          title={`Временный пароль · ${resetTarget.displayName || resetTarget.username}`}
          onClose={closePasswordReset}
          width={470}
        >
          <div className="adm-resetform">
            {!resetDone ? (
              <>
                <p className="adm-reset-lead">
                  Введите или сгенерируйте временный пароль. Пользователь войдёт по нему один раз и сразу
                  увидит обязательное окно установки собственного пароля.
                </p>
                <label className="adm-label">Временный пароль</label>
                <div className="adm-reset-password-row">
                  <input
                    className="set-input adm-reset-password"
                    type="text"
                    value={temporaryPassword}
                    onChange={(event) => setTemporaryPassword(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={resetBusy}
                    maxLength={72}
                  />
                  <button
                    className="ghost-btn"
                    type="button"
                    onClick={() => setTemporaryPassword(generateTemporaryPassword())}
                    disabled={resetBusy}
                  >
                    Новый
                  </button>
                </div>
                <label className="adm-label">Ключ восстановления администратора</label>
                <input
                  ref={escrowFileInput}
                  type="file"
                  hidden
                  onChange={(event) => {
                    void pickEscrowFile(event.target.files?.[0] ?? null)
                    event.target.value = ''
                  }}
                />
                <div className="adm-escrow-row">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => escrowFileInput.current?.click()}
                    disabled={resetBusy}
                  >
                    {escrowKey ? 'Выбрать другой файл' : 'Выбрать файл ключа'}
                  </button>
                  {escrowKey ? (
                    <span className="adm-escrow-state ok">
                      <Icon name="lock" size={14} /> {escrowFileName || 'ключ вставлен'}
                    </span>
                  ) : (
                    <span className="adm-escrow-state">файл не выбран</span>
                  )}
                  {escrowStored && (
                    <button type="button" className="ghost-btn" onClick={dropStoredEscrowKey} disabled={resetBusy}>
                      Забыть ключ
                    </button>
                  )}
                </div>
                {!escrowStored && escrowCanStore && escrowKey && (
                  <label className="adm-escrow-remember">
                    <input
                      type="checkbox"
                      checked={escrowRemember}
                      onChange={(event) => setEscrowRemember(event.target.checked)}
                      disabled={resetBusy}
                    />
                    <span>Запомнить на этом устройстве — больше выбирать файл не придётся</span>
                  </label>
                )}
                <textarea
                  className="set-input adm-escrow-key"
                  value={escrowKey}
                  onChange={(event) => { setEscrowKey(event.target.value); setEscrowFileName('') }}
                  placeholder="…или вставьте содержимое файла escrow.key сюда"
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={resetBusy}
                />
                <div className="adm-reset-hint">
                  Ключ расшифровывается здесь, в вашем браузере, и на сервер не отправляется.
                  {escrowCanStore
                    ? ' Сохранённый ключ шифруется средствами системы — как ключ вашей переписки.'
                    : ' В браузере сохранить его нельзя: нет системного шифрования, поэтому файл выбирается заново на каждый сброс.'}
                </div>
                <div className="adm-reset-warning">
                  Сброс завершит все активные сессии и звонки пользователя. С ключом восстановления
                  прежняя переписка откроется у пользователя на любом устройстве. Без него — только
                  на том, где он уже пользовался приложением, или по его коду восстановления.
                </div>
                {resetError && <div className="adm-reset-error" role="alert">{resetError}</div>}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={closePasswordReset} disabled={resetBusy}>
                    Отмена
                  </button>
                  <button className="primary" onClick={doResetPassword} disabled={resetBusy || !temporaryPassword}>
                    {resetBusy ? 'Сбрасываем…' : 'Установить временный пароль'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="adm-reset-success">
                  <b>Пароль установлен</b>
                  <span>Передайте его пользователю безопасным способом. После закрытия окно его не сохранит.</span>
                </div>
                <label className="adm-label">Временный пароль</label>
                <div className="adm-reset-password-row">
                  <input
                    className="set-input adm-reset-password"
                    type="text"
                    value={temporaryPassword}
                    readOnly
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button className="primary" type="button" onClick={copyTemporaryPassword}>
                    {resetCopied ? 'Скопировано ✓' : 'Копировать'}
                  </button>
                </div>
                {keyRestore === 'done' && (
                  <div className="adm-reset-success">
                    <b>Переписка восстановлена</b>
                    <span>
                      Прежний ключ возвращён и закрыт этим временным паролём — пользователь откроет всю
                      историю с любого устройства, ничего не помня.
                    </span>
                  </div>
                )}
                {(keyRestore === 'skipped' || keyRestore === 'failed') && (
                  <div className="adm-reset-warning">
                    {keyRestore === 'failed' ? 'Ключ переписки восстановить не удалось: ' : ''}
                    {keyRestoreError}
                  </div>
                )}
                {resetMediaPending && (
                  <div className="adm-reset-warning">
                    Старые токены уже отозваны, но TarnMedia временно не подтвердил завершение активного звонка.
                  </div>
                )}
                {resetError && <div className="adm-reset-error" role="alert">{resetError}</div>}
                <div className="adm-banform-actions">
                  <button className="primary" onClick={closePasswordReset}>Готово</button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </PageShell>
  )
}
