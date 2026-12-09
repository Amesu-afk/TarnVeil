import { useEffect, useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { api } from '../lib/net/api'
import { cx } from '../lib/ui'
import { formatAgo, formatSize, plural } from '../lib/format'
import Skeleton from '../components/ui/Skeleton'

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

// Вкладка «Обзор»: статистика платформы и живые показатели сервера.
// Вынесена из AdminPage целиком; опрос системы идёт только пока открыта вкладка.
export default function AdminOverviewPanel({ onError }: { onError: (message: string) => void }) {
  const { token } = useAppCtx()
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [sys, setSys] = useState<AdminSystem | null>(null)
  const [sysEvery, setSysEvery] = useState<number>(readSysEvery)
  // История для мини-графиков: сюда складывается каждый пришедший замер.
  const [sysHist, setSysHist] = useState<SysHistory>({ cpu: [], mem: [], online: [], rss: [] })

  useEffect(() => {
    api
      .adminStats(token)
      .then((s) => setStats(s))
      .catch((e) => onError(e instanceof Error ? e.message : 'Не удалось загрузить данные'))
  }, [token, onError])

  // Живые показатели сервера: опрашиваем с выбранным периодом, пока открыт дашборд.
  // Опрос идёт «цепочкой» (следующий запрос ставится после ответа), иначе на коротком
  // периоде запросы наслаиваются друг на друга при медленной сети. В скрытой вкладке
  // не опрашиваем вовсе и обновляемся сразу, как только на неё вернулись.
  useEffect(() => {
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
  }, [token, sysEvery])

  return (
    <>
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
    </>
  )
}
