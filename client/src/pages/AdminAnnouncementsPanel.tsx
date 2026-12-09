import { useEffect, useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { api } from '../lib/net/api'
import { formatAgo } from '../lib/format'
import { confirmDialog } from '../components/ui/Dialogs'
import Skeleton from '../components/ui/Skeleton'

interface AnnouncementItem {
  id: string
  title: string
  body: string
  createdAt: string
  createdBy: string
}

// Вкладка «Объявления» админки: публикация «что нового» всем пользователям
// и список опубликованного. Вынесена из AdminPage целиком; свой список
// грузит при открытии вкладки вместо общего Promise.all на старте страницы.
export default function AdminAnnouncementsPanel() {
  const { token } = useAppCtx()
  const [announcements, setAnnouncements] = useState<AnnouncementItem[] | null>(null)
  const [annTitle, setAnnTitle] = useState('')
  const [annBody, setAnnBody] = useState('')
  const [annBusy, setAnnBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    api
      .listAnnouncements(token)
      .then((r) => setAnnouncements(r.announcements))
      .catch((e) => {
        setErr(e instanceof Error ? e.message : 'Не удалось загрузить объявления')
        setAnnouncements([])
      })
  }, [token])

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

  return (
    <>
      {err && <div className="adm-err">{err}</div>}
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
  )
}
