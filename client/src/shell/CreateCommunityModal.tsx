import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../components/ui/Modal'
import { api } from '../lib/net/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { useIsMobile } from '../hooks/useIsMobile'
import { communityHubPath } from '../lib/communityNavigation'

// «Создать сообщество» — минимальный поток: название → создаём и переходим внутрь.
// Тип (открытое/по приглашению) намеренно не вводим: в бэкенде нет поля видимости и
// каталога публичных сообществ, поэтому переключатель был бы дезинформирующей заглушкой.
export default function CreateCommunityModal({ onClose }: { onClose: () => void }) {
  const nav = useNavigate()
  const { token } = useAppCtx()
  const data = useAppData()
  const isMobile = useIsMobile()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const canSubmit = name.trim().length >= 2 && !busy

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError('')
    try {
      const res = await api.createServer(name.trim(), token)
      await data.reloadServers()
      onClose()
      const id = res?.server?.id
      void nav(id ? (isMobile ? `/communities/${id}` : communityHubPath(id)) : '/communities')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать')
      setBusy(false)
    }
  }

  return (
    <Modal title="Создать сообщество" onClose={onClose}>
      <form className="gdm-create" onSubmit={submit}>
        <label className="gdm-create-label">
          Название сообщества
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Например, Игровая компания"
            maxLength={60}
          />
        </label>
        <p className="cf-hint">Своё пространство с текстовыми каналами и голосовыми комнатами. Пригласить участников можно будет по ссылке.</p>
        {error && <div className="gdm-create-error">{error}</div>}
        <div className="gdm-create-actions">
          <span>Минимум 2 символа</span>
          <button type="submit" disabled={!canSubmit}>
            {busy ? 'Создаём…' : 'Создать'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
