import { useState } from 'react'
import Modal from '../components/ui/Modal'
import { useAppCtx } from '../app/AppContext'
import { api } from '../lib/net/api'
import type { AdminUser } from './AdminUsersPanel'

// Модалка бана пользователя: причина и срок. Вынесена из AdminPage;
// родитель обновляет список через onBanned и показывает ошибки через onError.
export default function AdminBanModal({
  target,
  onClose,
  onBanned,
  onError
}: {
  target: AdminUser
  onClose: () => void
  onBanned: (userId: string, bannedUntil: string | null, reason: string | null) => void
  onError: (message: string) => void
}) {
  const { token } = useAppCtx()
  const [banReason, setBanReason] = useState('')
  const [banDays, setBanDays] = useState('0') // '0' = бессрочно
  const [banBusy, setBanBusy] = useState(false)

  async function doBan() {
    if (banBusy) return
    setBanBusy(true)
    onError('')
    try {
      const days = Number(banDays) > 0 ? Number(banDays) : null
      const res = await api.adminBanUser(target.id, banReason.trim(), days, token)
      const until: string | null = res.bannedUntil ?? null
      onBanned(target.id, until, banReason.trim() || null)
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Не удалось забанить')
    } finally {
      setBanBusy(false)
    }
  }

  return (
    <Modal title={`Бан · ${target.displayName || target.username}`} onClose={onClose} width={420}>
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
          <button className="ghost-btn" onClick={onClose} disabled={banBusy}>
            Отмена
          </button>
          <button className="btn-danger" onClick={doBan} disabled={banBusy}>
            {banBusy ? 'Бан…' : 'Забанить'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
