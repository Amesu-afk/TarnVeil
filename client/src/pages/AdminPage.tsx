import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useAppCtx } from '../app/AppContext'
import { useLastSeenLabel } from '../app/AppData'
import PageShell from '../components/ui/PageShell'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { confirmDialog } from '../components/ui/Dialogs'
import Skeleton from '../components/ui/Skeleton'
import { api, ApiError, type AdminServer } from '../lib/net/api'
import { issueRecoveryFromEscrow, readSealedRecoveryCode, rewrapEscrowedKey } from '../lib/crypto/e2ee'
import { escrowStoreAvailable, forgetEscrowKey, loadEscrowKey, saveEscrowKey } from '../lib/crypto/escrowStore'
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
  // Признаки резервных копий ключа переписки: видно ДО сброса пароля, чем он кончится.
  hasEscrowBackup?: boolean
  hasRecoveryCode?: boolean
  _count?: { messages: number; ownedServers: number; memberships: number }
}

// Шаги окна восстановления доступа: сначала выбор по ситуации, затем один из двух
// сценариев. 'reset' — сброс пароля (он же сам возвращает переписку, если под рукой
// ключ восстановления); 'code' — выдача самостоятельного кода, в том числе для
// архивных пар ключей, до которых сброс вообще не дотягивается.
type AccessStep = 'choose' | 'reset' | 'code'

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
  discussion: 'Текстовый канал',
  post: 'Сообщение в текстовом канале'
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

// Мини-график последних замеров. Одиночная цифра прячет всплеск: процессор успевает
// скакнуть и вернуться между двумя взглядами на экран, а на истории это видно. Рисуем
// сами, без библиотеки: ломаная в SVG на 100×28 «единиц», растянутая по ширине плитки
// (preserveAspectRatio="none"), поэтому толщину линии держим non-scaling-stroke.
const SPARK_W = 100
const SPARK_H = 28

type SysLevel = 'ok' | 'warn' | 'crit' | 'brand'

function Spark({ points, level, scaleMax }: { points: number[]; level: SysLevel; scaleMax?: number }) {
  // Одна точка — это ещё не график: рисуем пустое поле той же высоты, чтобы плитка
  // не подпрыгнула, когда придёт второй замер.
  if (points.length < 2) return <div className={cx('adm-spark', level, 'empty')} />

  // Шкала процентов всегда 0–100 (иначе тихая машина «нарисует» себе полную загрузку),
  // а у величин без потолка — от нуля до пика с запасом, чтобы вершина не липла к краю.
  const hi = Math.max(1, scaleMax ?? Math.max(...points) * 1.15)
  const xy = points.map((v, i) => {
    const x = (i / (points.length - 1)) * SPARK_W
    const t = Math.min(1, Math.max(0, v / hi))
    // Отступ в 1 единицу сверху и снизу — иначе половина линии срезается краем viewBox.
    const y = SPARK_H - 1 - t * (SPARK_H - 2)
    return `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`
  })
  const line = xy.join(' ')
  const area = `M0,${SPARK_H} L${line.replace(/ /g, ' L')} L${SPARK_W},${SPARK_H} Z`

  return (
    <svg
      className={cx('adm-spark', level)}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {/* Половина шкалы — чтобы 7% и 70% читались с одного взгляда */}
      {scaleMax !== undefined && (
        <line className="adm-spark-mid" x1="0" y1={SPARK_H / 2} x2={SPARK_W} y2={SPARK_H / 2} vectorEffect="non-scaling-stroke" />
      )}
      <path className="adm-spark-area" d={area} />
      <polyline className="adm-spark-line" points={line} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

// «Живая» плитка: крупное значение, под ним история замеров, снизу подробности.
function SysTile({
  label,
  value,
  sub,
  points,
  level,
  scaleMax
}: {
  label: string
  value: string
  sub?: string
  points: number[]
  level: SysLevel
  scaleMax?: number
}) {
  return (
    <div className="adm-sys-tile">
      <div className="adm-sys-label">{label}</div>
      <div className={cx('adm-sys-big', level === 'warn' && 'warn', level === 'crit' && 'crit')}>{value}</div>
      <Spark points={points} level={level} scaleMax={scaleMax} />
      {sub && <div className="adm-sys-sub">{sub}</div>}
    </div>
  )
}

// Порог тот же, что у полосок: до 70% зелёный, до 90% жёлтый, дальше красный.
function levelOf(percent: number): SysLevel {
  return percent >= 90 ? 'crit' : percent >= 70 ? 'warn' : 'ok'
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

// Период опроса живых метрик. Выбор админа переживает перезагрузку страницы:
// на «боевом» сервере хочется секунду, на слабой машине — реже.
const SYS_EVERY_KEY = 'admin:sysEvery'
const SYS_EVERY_OPTIONS = [1000, 2000, 5000, 15000]
const SYS_EVERY_DEFAULT = 2000

function readSysEvery(): number {
  const raw = Number(localStorage.getItem(SYS_EVERY_KEY))
  return SYS_EVERY_OPTIONS.includes(raw) ? raw : SYS_EVERY_DEFAULT
}

// Сколько замеров держим для мини-графиков: на секундном периоде это последние
// полторы минуты, на 15-секундном — почти полчаса. Больше не нужно: карточка про
// «что с машиной прямо сейчас», а не про историю за сутки.
const SYS_HISTORY_MAX = 90

interface SysHistory {
  cpu: number[]
  mem: number[]
  online: number[]
  rss: number[]
}

function pushed(arr: number[], v: number): number[] {
  const next = arr.length >= SYS_HISTORY_MAX ? arr.slice(arr.length - SYS_HISTORY_MAX + 1) : arr.slice()
  next.push(v)
  return next
}

function withSample(hist: SysHistory, s: AdminSystem): SysHistory {
  return {
    cpu: pushed(hist.cpu, s.cpu.percent),
    mem: pushed(hist.mem, (s.memory.used / Math.max(1, s.memory.total)) * 100),
    online: pushed(hist.online, s.online.foreground),
    rss: pushed(hist.rss, s.process.rss)
  }
}

type Tab = 'overview' | 'users' | 'communities' | 'reports' | 'audit' | 'announcements'

// Админ-панель: единое «пространство» для модерации платформы (только для администратора).
export default function AdminPage() {
  const { user, token } = useAppCtx()
  const lastSeenLabel = useLastSeenLabel()
  const [tab, setTab] = useState<Tab>('overview')
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [sys, setSys] = useState<AdminSystem | null>(null)
  const [sysEvery, setSysEvery] = useState<number>(readSysEvery)
  // История для мини-графиков: сюда складывается каждый пришедший замер.
  const [sysHist, setSysHist] = useState<SysHistory>({ cpu: [], mem: [], online: [], rss: [] })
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
  const [announcements, setAnnouncements] = useState<AnnouncementItem[] | null>(null)
  const [annTitle, setAnnTitle] = useState('')
  const [annBody, setAnnBody] = useState('')
  const [annBusy, setAnnBusy] = useState(false)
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
  const [accessStep, setAccessStep] = useState<AccessStep>('choose')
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
  const [escrowError, setEscrowError] = useState('')
  // Сервер отказывает в сбросе, если у человека нет ни одной копии ключа. Обходить
  // этот отказ можно, но только руками и осознанно — галочка появляется после отказа.
  const [resetBlocked, setResetBlocked] = useState(false)
  const [confirmHistoryLoss, setConfirmHistoryLoss] = useState(false)
  const escrowFileInput = useRef<HTMLInputElement>(null)
  const recoverFileInput = useRef<HTMLInputElement>(null)

  // Выдача кода восстановления — шаг того же окна, но действие принципиально другое:
  // эскроу-копия открывается ключом администратора когда угодно, а результат — само-
  // стоятельный код, который человек введёт сам. Пароль пользователя знать не нужно,
  // окно «пока стоит mustChangePassword» не действует, попыток сколько угодно.
  const [recoverBusy, setRecoverBusy] = useState(false)
  const [recoverError, setRecoverError] = useState('')
  const [recoverBackup, setRecoverBackup] = useState<Awaited<
    ReturnType<typeof api.adminKeyBackup>
  > | null>(null)
  const [issuedCode, setIssuedCode] = useState('')
  const [issuedCopied, setIssuedCopied] = useState(false)
  const [issuedForRetired, setIssuedForRetired] = useState(false)
  // Код, выпущенный заранее и просто прочитанный ключом администратора. Показывается
  // рядом с формой: он уже работает, но не должен закрывать собой выдачу кодов
  // для архивных пар.
  const [presetCode, setPresetCode] = useState('')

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
        const [r, a, s, an, srv] = await Promise.all([
          api.adminListReports(token),
          api.adminAuditLog(token),
          api.adminStats(token),
          api.listAnnouncements(token),
          api.adminListServers(token)
        ])
        setReports(r.reports)
        setAudit(a.actions)
        setStats(s)
        setAnnouncements(an.announcements)
        setAdminServers(srv.servers)
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Не удалось загрузить данные')
      }
    })()
  }, [token, user.isAdmin])

  // Живые показатели сервера: опрашиваем с выбранным периодом, пока открыт дашборд.
  // Опрос идёт «цепочкой» (следующий запрос ставится после ответа), иначе на коротком
  // периоде запросы наслаиваются друг на друга при медленной сети. В скрытой вкладке
  // не опрашиваем вовсе и обновляемся сразу, как только на неё вернулись.
  useEffect(() => {
    if (!user.isAdmin || tab !== 'overview') return
    let active = true
    let inflight = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      // Второй цепочки быть не должно: возврат на вкладку во время запроса иначе
      // запустил бы параллельный опрос и период фактически удвоился бы.
      if (!active || inflight) return
      inflight = true
      api
        .adminSystem(token)
        .then((s) => {
          if (!active) return
          setSys(s)
          setSysHist((h) => withSample(h, s))
        })
        .catch(() => {})
        .finally(() => {
          inflight = false
          if (active && !document.hidden) timer = setTimeout(load, sysEvery)
        })
    }
    const onVisible = () => {
      if (document.hidden) {
        clearTimeout(timer)
      } else {
        clearTimeout(timer)
        load()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    load()
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [token, user.isAdmin, tab, sysEvery])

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

  // Вход в восстановление доступа. Состояние ключей подтягиваем сразу: без него выбор
  // сценария делался бы вслепую — например, код предлагался бы там, где выдавать его не из чего.
  async function openAccessRecovery(target: AdminUser) {
    setAccessTarget(target)
    setAccessStep('choose')
    setTemporaryPassword(generateTemporaryPassword())
    setResetDone(false)
    setResetError('')
    setEscrowError('')
    setResetCopied(false)
    setResetMediaPending(false)
    setResetBlocked(false)
    setConfirmHistoryLoss(false)
    setRecoverBusy(false)
    setRecoverError('')
    setRecoverBackup(null)
    setIssuedCode('')
    setIssuedCopied(false)
    setIssuedForRetired(false)
    setPresetCode('')
    setKeyRestore('none')
    setKeyRestoreError('')
    try {
      setRecoverBackup(await api.adminKeyBackup(target.id, token))
    } catch (e) {
      // Не блокируем сброс: он не зависит от этих данных, они лишь уточняют выбор.
      setRecoverError(e instanceof Error ? e.message : 'Не удалось получить состояние ключей')
    }
  }

  // Ключ подставляется сам, если он сохранён на этом устройстве: администратор
  // выбирает файл один раз, а не на каждый сброс.
  useEffect(() => {
    if (!accessTarget) return
    let cancelled = false
    void (async () => {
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
  }, [accessTarget])

  async function pickEscrowFile(file: File | null) {
    if (!file) return
    const text = (await file.text()).trim()
    if (!text || !/^[A-Za-z0-9+/=s]+$/.test(text)) {
      setEscrowError('Это не похоже на файл ключа восстановления')
      return
    }
    setEscrowError('')
    setEscrowKey(text)
    setEscrowFileName(file.name)
  }

  // Запоминаем ключ на устройстве только после успешной операции: до неё неизвестно,
  // тот ли это файл, а сохранять заведомо негодный ключ — вредная услуга.
  async function rememberEscrowKeyIfAsked() {
    if (!escrowRemember || escrowStored) return
    const saved = await saveEscrowKey(escrowKey.trim())
    setEscrowStored(saved)
    if (saved) setEscrowFileName('сохранён на этом устройстве')
  }

  // Заранее выпущенный код распечатывается сразу, как только есть и копия, и файл
  // ключа: выдавать новый в этом случае незачем — рабочий уже существует.
  //
  // Отдельно от issuedCode (кода, выданного только что): готовый код показывается
  // ВМЕСТЕ с формой, а не вместо неё. Иначе он перекрывал бы экран выдачи целиком,
  // и до кодов для архивных пар — единственного пути к переписке под прежним ключом —
  // нельзя было бы добраться вообще.
  useEffect(() => {
    const sealed = recoverBackup?.adminRecoveryCodeSealed
    if (!sealed || !escrowKey.trim() || issuedCode || presetCode) return
    let cancelled = false
    readSealedRecoveryCode(escrowKey.trim(), sealed)
      .then((code) => {
        if (!cancelled) setPresetCode(code)
      })
      .catch((e) => {
        if (!cancelled) setEscrowError(e instanceof Error ? e.message : 'Не удалось прочитать код')
      })
    return () => { cancelled = true }
  }, [recoverBackup, escrowKey, issuedCode, presetCode])

  // Не админ — на главную (на случай прямого захода по /#/admin).
  //
  // Выход обязан стоять НИЖЕ всех хуков. Раньше он был сразу после загрузки данных,
  // а два useEffect объявлялись после него: пока прав хватало, рендер шёл по полному
  // списку хуков, но в момент снятия прав на живой странице React получал на два хука
  // меньше и падал с «Rendered fewer hooks than expected» — вместо перехода на главную
  // пользователь увидел бы сломанный экран. Сами эффекты ниже безопасны и без прав:
  // они завязаны на accessTarget/recoverBackup, а те у неадмина пусты.
  if (!user.isAdmin) return <Navigate to="/" replace />

  // Назад к выбору сценария: пока ничего не сделано, вернуться должно быть можно —
  // администратор нередко понимает, что нужен другой путь, уже открыв первый.
  function backToChoice() {
    if (resetBusy || recoverBusy || resetDone || issuedCode) return
    setAccessStep('choose')
    setResetError('')
    setRecoverError('')
    setEscrowError('')
  }

  // retiredKeyId — код для АРХИВНОЙ пары: открывает переписку, зашифрованную до
  // очередной смены ключа. Без него код выдаётся для текущей пары.
  async function doIssueRecovery(retiredKeyId?: string) {
    if (!accessTarget || recoverBusy) return
    const sealed = retiredKeyId
      ? recoverBackup?.retired.find((entry) => entry.id === retiredKeyId)?.escrowEncPrivKey
      : recoverBackup?.escrowEncPrivKey
    if (!sealed) return
    if (!escrowKey.trim()) {
      setEscrowError('Выберите файл ключа восстановления')
      return
    }
    setRecoverBusy(true)
    setRecoverError('')
    try {
      // Распечатывание и перешифровка идут ЗДЕСЬ, в браузере: закрытая половина
      // эскроу-ключа на сервер не уходит — туда попадает только готовая обёртка.
      const issued = await issueRecoveryFromEscrow(escrowKey.trim(), sealed)
      const result = await api.adminIssueRecovery(
        accessTarget.id,
        issued.recoveryEncPrivKey,
        issued.adminRecoveryCodeSealed,
        token,
        retiredKeyId,
        issued.recoveryVerifier
      )
      if (result.audit) setAudit((previous) => [result.audit, ...(previous ?? [])])
      setIssuedCode(issued.code)
      setIssuedForRetired(!!retiredKeyId)
      await rememberEscrowKeyIfAsked()
    } catch (e) {
      setRecoverError(e instanceof Error ? e.message : 'Не удалось выдать код восстановления')
    } finally {
      setRecoverBusy(false)
    }
  }

  async function dropStoredEscrowKey() {
    await forgetEscrowKey()
    setEscrowKey('')
    setEscrowStored(false)
    setEscrowRemember(false)
    setEscrowFileName('')
  }

  function closeAccessRecovery() {
    if (resetBusy || recoverBusy) return
    setAccessTarget(null)
    setAccessStep('choose')
    setRecoverBackup(null)
    setRecoverError('')
    setIssuedCode('')
    setIssuedCopied(false)
    setIssuedForRetired(false)
    setPresetCode('')
    setTemporaryPassword('')
    setResetDone(false)
    setResetError('')
    setEscrowError('')
    setResetCopied(false)
    setResetMediaPending(false)
    setResetBlocked(false)
    setConfirmHistoryLoss(false)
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
    if (!accessTarget || resetBusy || resetDone) return
    if (temporaryPassword.length < 10) {
      setResetError('Временный пароль — минимум 10 символов')
      return
    }
    if (new TextEncoder().encode(temporaryPassword).length > 72) {
      setResetError('Временный пароль слишком длинный (максимум 72 байта)')
      return
    }

    setResetBusy(true)
    setResetError('')
    try {
      const result = await api.adminResetPassword(
        accessTarget.id,
        temporaryPassword,
        token,
        confirmHistoryLoss
      )
      setUsers(
        (previous) =>
          previous?.map((item) =>
            item.id === accessTarget.id ? { ...item, mustChangePassword: true } : item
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
          // Токен привязывает возврат ключа к этому сбросу: если пароль успели сбросить
          // заново, сервер откажет, и мы не запрём ключ под уже недействительным паролем.
          const restore = await api.adminRestoreKey(accessTarget.id, rewrapped, token, result.keyRestoreToken)
          if (restore.audit) setAudit((previous) => [restore.audit, ...(previous ?? [])])
          setKeyRestore('done')
          await rememberEscrowKeyIfAsked()
        } catch (keyFailure) {
          setKeyRestore('failed')
          setKeyRestoreError(keyFailure instanceof Error ? keyFailure.message : 'Не удалось восстановить ключ переписки')
        }
      }
    } catch (resetFailure) {
      // Сервер отказал: копий ключа нет вообще. Это не ошибка ввода, а предложение
      // сделать по-другому — поэтому показываем не только текст, но и выход из ситуации.
      if (resetFailure instanceof ApiError && resetFailure.data?.code === 'no_key_backup') {
        setResetBlocked(true)
      }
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
    if (!(await confirmDialog({ title: 'Удалить это объявление?', confirmLabel: 'Удалить', danger: true }))) return
    setErr('')
    try {
      await api.adminDeleteAnnouncement(id, token)
      setAnnouncements((prev) => prev?.filter((a) => a.id !== id) ?? null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось удалить')
    }
  }

  // Аккаунты без единой копии ключа. Пока такой человек не зашёл в приложение хотя бы
  // раз, первый же забытый им пароль стоит ему всей личной переписки — и сделать с этим
  // задним числом будет нельзя ничего. Их надо видеть списком и звать зайти.
  // Поиск и фильтр «без копии ключа» выполняет сервер: список пользователей
  // пагинирован, и фильтровать только загруженную страницу было бы неверно.
  const shownUsers = users ?? []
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
        {tab === 'overview' && (
          <>
            {stats === null ? (
              <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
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
                    <div className="adm-metric-label">Текстовых каналов</div>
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

                {/* Живое здоровье машины: CPU/память/диск/онлайн, период опроса выбирает админ */}
                <div className="adm-dash-card">
                  <div className="adm-dash-head">
                    <h3 className="adm-dash-h">Сервер</h3>
                    <label className="adm-sys-every">
                      <span className="adm-sys-pulse" aria-hidden="true" />
                      Обновлять
                      <select
                        value={sysEvery}
                        onChange={(e) => {
                          const ms = Number(e.target.value)
                          setSysEvery(ms)
                          localStorage.setItem(SYS_EVERY_KEY, String(ms))
                        }}
                      >
                        {SYS_EVERY_OPTIONS.map((ms) => (
                          <option key={ms} value={ms}>
                            раз в {ms / 1000} с
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {sys === null ? (
                    <div className="adm-dash-empty">Загрузка…</div>
                  ) : (
                    <>
                      {/* Живое: меняется от замера к замеру, поэтому крупно и с историей */}
                      <div className="adm-sys-live">
                        <SysTile
                          label="Процессор"
                          value={`${Math.round(sys.cpu.percent)}%`}
                          sub={`load ${sys.cpu.load1} / ${sys.cpu.load5} / ${sys.cpu.load15} · ${sys.cpu.cores} ${plural(sys.cpu.cores, 'ядро', 'ядра', 'ядер')}`}
                          points={sysHist.cpu}
                          level={levelOf(sys.cpu.percent)}
                          scaleMax={100}
                        />
                        <SysTile
                          label="Память"
                          value={formatSize(sys.memory.used)}
                          sub={`из ${formatSize(sys.memory.total)} · доступно ${formatSize(sys.memory.available)}`}
                          points={sysHist.mem}
                          level={levelOf((sys.memory.used / Math.max(1, sys.memory.total)) * 100)}
                          scaleMax={100}
                        />
                        <SysTile
                          label="Онлайн сейчас"
                          value={nf.format(sys.online.foreground)}
                          sub={`${sys.online.connected} на связи · ${sys.online.sockets} ${plural(sys.online.sockets, 'соединение', 'соединения', 'соединений')}`}
                          points={sysHist.online}
                          level="brand"
                        />
                        <SysTile
                          label="Процесс Node"
                          value={formatSize(sys.process.rss)}
                          sub={`heap ${formatSize(sys.process.heapUsed)} · ${sys.process.node}`}
                          points={sysHist.rss}
                          level="brand"
                        />
                      </div>

                      {/* Медленное: диск, хранилища и бэкапы — им хватает строчки */}
                      <div className="adm-sys-grid">
                        {/* Процент занятого считаем как df: от того, что реально можно занять.
                            Часть блоков (обычно 5 %) зарезервирована под root и не входит ни в
                            used, ни в free — деление на total занижало бы полосу против df. */}
                        {sys.disk && (
                          <SysGauge
                            label="Диск"
                            percent={(sys.disk.used / Math.max(1, sys.disk.used + sys.disk.free)) * 100}
                            value={`${formatSize(sys.disk.used)} из ${formatSize(sys.disk.total)}`}
                            sub={`свободно ${formatSize(sys.disk.free)}`}
                          />
                        )}
                        <SysStat
                          label="Аптайм приложения"
                          value={formatUptime(sys.process.uptimeSec)}
                          sub={`машина: ${formatUptime(sys.host.uptimeSec)}`}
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
                    </>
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
              {keylessCount > 0 && (
                <button
                  type="button"
                  className={cx('ghost-btn small', onlyKeyless && 'active')}
                  onClick={() => setOnlyKeyless((v) => !v)}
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
                          <button className="ghost-btn small" onClick={() => void openAccessRecovery(u)}>
                            Восстановить доступ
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
            {usersNextOffset !== null && (
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--sp-3)' }}>
                <button
                  type="button"
                  className="ghost-btn small"
                  disabled={usersLoading}
                  onClick={() => void loadUsers(usersNextOffset)}
                >
                  {usersLoading ? 'Загрузка…' : 'Показать ещё'}
                </button>
              </div>
            )}
          </>
        )}

        {/* --- Сообщества: отметка «официальное» для экрана первого входа --- */}
        {tab === 'communities' && (
          <>
            <div className="adm-note">
              Официальное сообщество видит новичок на экране первого входа и вступает в него одним
              кликом, без приглашения. Приветственный чат — закреплённый текстовый канал этого
              сообщества (если закреплённых нет, берём самое живое).
            </div>
            {adminServers === null ? (
              <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
            ) : adminServers.length === 0 ? (
              <div className="adm-empty">Сообществ пока нет</div>
            ) : (
              <div className="adm-list">
                {adminServers.map((s) => (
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
                        onChange={() => toggleOfficial(s)}
                      />
                    </label>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* --- Жалобы --- */}
        {tab === 'reports' && (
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
              <div className="adm-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 8 }}><Skeleton width="60%" height={14} /><Skeleton width="40%" height={14} /></div>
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

      {accessTarget && (
        <Modal
          title={`Восстановление доступа · ${accessTarget.displayName || accessTarget.username}`}
          onClose={closeAccessRecovery}
          width={470}
        >
          <div className="adm-resetform">
            {/* Шаг выбора. Сценария всего два, но разница между ними неочевидна, поэтому
                каждый подписан тем, когда он нужен, а состояние ключей показано рядом —
                иначе выбирать пришлось бы вслепую. */}
            {accessStep === 'choose' && (
              <>
                <p className="adm-reset-lead">
                  Чаще всего нужен первый пункт: сброс пароля сам возвращает и переписку, если
                  ключ восстановления у вас под рукой.
                </p>
                <div className="adm-reset-hint">
                  {!recoverBackup
                    ? 'Проверяем состояние ключей…'
                    : [
                        `копия ключа переписки: ${recoverBackup.escrowEncPrivKey ? 'есть' : 'нет'}`,
                        `свой код у пользователя: ${recoverBackup.hasOwnRecoveryCode ? 'есть' : 'нет'}`,
                        ...(recoverBackup.retired.length
                          ? [`архивных пар ключей: ${recoverBackup.retired.length}`]
                          : [])
                      ].join(' · ')}
                </div>

                <button className="adm-access-choice" type="button" onClick={() => setAccessStep('reset')}>
                  <b>Сбросить пароль и вернуть переписку</b>
                  <span>
                    Человек забыл пароль. Выдадите временный — и прежняя переписка вернётся сама,
                    на любом устройстве. Все его сессии и звонки при этом завершатся.
                  </span>
                </button>

                <button
                  className="adm-access-choice"
                  type="button"
                  onClick={() => setAccessStep('code')}
                  disabled={!recoverBackup?.escrowEncPrivKey && !recoverBackup?.retired.length}
                >
                  <b>Выдать код восстановления</b>
                  <span>
                    Пароль менять не нужно, окно после сброса уже закрыто — или надо открыть
                    переписку под прежними ключами, до которой сброс не дотягивается.
                  </span>
                </button>

                {recoverBackup && !recoverBackup.escrowEncPrivKey && (
                  <div className="adm-reset-warning">
                    Резервной копии ключа нет — вернуть переписку нечем, сброс оставит её закрытой.
                    Копия появляется сама при первом входе в свежую версию приложения: если человек
                    ещё может войти, попросите его сделать это до сброса.
                  </div>
                )}
                {recoverError && <div className="adm-reset-error" role="alert">{recoverError}</div>}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={closeAccessRecovery}>Закрыть</button>
                </div>
              </>
            )}

            {accessStep === 'reset' && (!resetDone ? (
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
                {(escrowError || resetError) && (
                  <div className="adm-reset-error" role="alert">{escrowError || resetError}</div>
                )}
                {resetBlocked && (
                  // Отказ сервера: копий ключа нет ни одной. Правильный выход — не
                  // обходить запрет, а попросить человека зайти в приложение, поэтому
                  // рекомендация идёт первой, а галочка обхода — последней.
                  <div className="adm-reset-warning">
                    <b>Что делать вместо сброса</b>
                    <p>
                      Попросите человека просто открыть приложение и войти под своим паролем —
                      копия ключа создастся автоматически при первом же входе. После этого сброс
                      станет безопасным, и переписка переживёт его целиком.
                    </p>
                    <p>
                      Если войти он уже не может и переписку всё равно не спасти — сброс можно
                      выполнить принудительно.
                    </p>
                    <label className="adm-escrow-remember">
                      <input
                        type="checkbox"
                        checked={confirmHistoryLoss}
                        onChange={(event) => setConfirmHistoryLoss(event.target.checked)}
                        disabled={resetBusy}
                      />
                      <span>Сбросить всё равно — понимаю, что личная переписка будет потеряна</span>
                    </label>
                  </div>
                )}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={backToChoice} disabled={resetBusy}>
                    Назад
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
                  <button className="primary" onClick={closeAccessRecovery}>Готово</button>
                </div>
              </>
            ))}

            {accessStep === 'code' && (issuedCode ? (
              <>
                <div className="adm-reset-success">
                  {/* Здесь всегда именно ВЫДАННЫЙ сейчас код: заранее выпущенный
                      показывается отдельным блоком на форме и сюда не попадает. */}
                  <b>Код восстановления выдан</b>
                  <span>
                    {issuedForRetired
                      ? 'Передайте его пользователю. Он вводит код в настройках, в разделе «Переписка под прежним ключом», — и сообщения, зашифрованные до смены ключа, открываются. Сброс пароля для этого не нужен.'
                      : 'Передайте его пользователю. Он вводит код в настройках, в разделе «Доступ к личной переписке», — или на экране установки нового пароля, если пароль тоже сбрасывался. Прежний код при этом перестаёт работать.'}
                  </span>
                </div>
                <div className="adm-issued-code">
                  <code>{issuedCode}</code>
                  <button
                    className="primary"
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(issuedCode)
                        setIssuedCopied(true)
                        window.setTimeout(() => setIssuedCopied(false), 1800)
                      } catch {
                        setRecoverError('Не удалось скопировать. Выделите код и скопируйте вручную.')
                      }
                    }}
                  >
                    {issuedCopied ? 'Скопировано ✓' : 'Копировать'}
                  </button>
                </div>
                <div className="adm-reset-warning">
                  {issuedForRetired ? (
                    <>
                      Код для архивной пары открывает только прежнюю переписку. Пароль им не меняется:
                      в аккаунт человек должен войти сам, а код введёт в настройках.
                    </>
                  ) : (
                    <>
                      Этим кодом человек и войдёт, и вернёт переписку — на экране входа, по ссылке
                      «Забыли пароль?». Сбрасывать пароль отдельно не нужно; все прежние сеансы при
                      этом завершатся.
                    </>
                  )}
                </div>
                {recoverError && <div className="adm-reset-error" role="alert">{recoverError}</div>}
                <div className="adm-banform-actions">
                  <button className="primary" onClick={closeAccessRecovery}>Готово</button>
                </div>
              </>
            ) : (
              <>
                <p className="adm-reset-lead">
                  Ваш ключ восстановления открывает резервную копию ключа переписки этого пользователя
                  и превращает её в одноразовый код. Код можно выдать когда угодно и сколько угодно раз —
                  сброс пароля для этого не нужен.
                </p>
                {recoverBackup && !recoverBackup.escrowEncPrivKey && (
                  <div className="adm-reset-warning">
                    У пользователя нет резервной копии ключа — восстановить переписку нечем. Копия
                    появляется при первом входе в свежую версию приложения.
                  </div>
                )}
                {recoverBackup?.adminRecoveryIssuedAt && (
                  <div className="adm-reset-hint">
                    Код уже выдавался {formatAgo(recoverBackup.adminRecoveryIssuedAt)}. Новый код заменит прежний.
                  </div>
                )}
                {/* Готовый код, выпущенный заранее: выдавать новый незачем, он уже работает. */}
                {presetCode && (
                  <>
                    <div className="adm-reset-success">
                      <b>Готовый код восстановления</b>
                      <span>
                        Выпущен заранее и уже работает — передайте его пользователю. Выдавать новый
                        нужно, только если этот утёк или потерян.
                      </span>
                    </div>
                    <div className="adm-issued-code">
                      <code>{presetCode}</code>
                      <button
                        className="primary"
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(presetCode)
                            setIssuedCopied(true)
                            window.setTimeout(() => setIssuedCopied(false), 1800)
                          } catch {
                            setRecoverError('Не удалось скопировать. Выделите код и скопируйте вручную.')
                          }
                        }}
                      >
                        {issuedCopied ? 'Скопировано ✓' : 'Копировать'}
                      </button>
                    </div>
                  </>
                )}
                <label className="adm-label">Ключ восстановления администратора</label>
                <input
                  ref={recoverFileInput}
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
                    onClick={() => recoverFileInput.current?.click()}
                    disabled={recoverBusy}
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
                    <button type="button" className="ghost-btn" onClick={dropStoredEscrowKey} disabled={recoverBusy}>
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
                      disabled={recoverBusy}
                    />
                    <span>Запомнить на этом устройстве — больше выбирать файл не придётся</span>
                  </label>
                )}
                {/* Тот же способ ввода, что и на шаге сброса: окно одно, и ключ в нём
                    должен приниматься одинаково, где бы он ни понадобился. */}
                <textarea
                  className="set-input adm-escrow-key"
                  value={escrowKey}
                  onChange={(event) => { setEscrowKey(event.target.value); setEscrowFileName('') }}
                  placeholder="…или вставьте содержимое файла escrow.key сюда"
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={recoverBusy}
                />
                <div className="adm-reset-hint">
                  Копия расшифровывается здесь, в вашем браузере: закрытая половина ключа на сервер
                  не отправляется — туда уходит только обёртка, закрытая выданным кодом.
                </div>
                {recoverBackup?.hasOwnRecoveryCode && (
                  <div className="adm-reset-hint">
                    У пользователя есть и собственный код восстановления — он продолжит работать,
                    выданный код его не отменяет.
                  </div>
                )}

                {/* Архивные пары: переписка, зашифрованная до очередной смены ключа.
                    Код для них — отдельный, потому что и ключи там другие. */}
                {!!recoverBackup?.retired.length && (
                  <>
                    <label className="adm-label">Переписка под прежними ключами</label>
                    <div className="adm-reset-hint">
                      Ключ у этого человека менялся. Сообщения, зашифрованные до смены, откроются
                      отдельным кодом — он вводит его в настройках, в разделе «Переписка под
                      прежним ключом».
                    </div>
                    {recoverBackup.retired.map((entry) => (
                      <div className="adm-escrow-row" key={entry.id}>
                        <span className="adm-escrow-state">
                          сменён {formatAgo(entry.retiredAt)}
                          {entry.alreadyIssued ? ' · код уже выдавался' : ''}
                        </span>
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() => doIssueRecovery(entry.id)}
                          disabled={recoverBusy || !escrowKey.trim()}
                        >
                          Выдать код для этой пары
                        </button>
                      </div>
                    ))}
                  </>
                )}
                {(escrowError || recoverError) && (
                  <div className="adm-reset-error" role="alert">{escrowError || recoverError}</div>
                )}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={backToChoice} disabled={recoverBusy}>
                    Назад
                  </button>
                  <button
                    className="primary"
                    onClick={() => doIssueRecovery()}
                    disabled={recoverBusy || !recoverBackup?.escrowEncPrivKey || !escrowKey.trim()}
                  >
                    {recoverBusy ? 'Выдаём…' : 'Выдать код восстановления'}
                  </button>
                </div>
              </>
            ))}
          </div>
        </Modal>
      )}
    </PageShell>
  )
}
