import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../components/ui/Modal'

// «Присоединиться по ссылке» — принимает и полную ссылку (…/#/join/CODE), и голый код.
// Само вступление выполняет JoinPage по адресу /join/:code.
export default function JoinByLinkModal({ onClose }: { onClose: () => void }) {
  const nav = useNavigate()
  const [value, setValue] = useState('')

  function submit(e: FormEvent) {
    e.preventDefault()
    const trimmed = value.trim()
    if (!trimmed) return
    // Вытаскиваем код после join/ или invite/, если это ссылка; иначе считаем весь ввод кодом.
    const match = trimmed.match(/(?:join|invite)\/([^/?#]+)/)
    const code = match ? match[1] : trimmed
    onClose()
    void nav(`/join/${code}`)
  }

  return (
    <Modal title="Присоединиться по ссылке" onClose={onClose}>
      <form className="gdm-create" onSubmit={submit}>
        <label className="gdm-create-label">
          Ссылка-приглашение
          <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="https://…" />
        </label>
        <p className="cf-hint">Вставьте ссылку-приглашение целиком или только её код.</p>
        <div className="gdm-create-actions">
          <span>Ссылка от друга или из сообщества</span>
          <button type="submit" disabled={!value.trim()}>
            Присоединиться
          </button>
        </div>
      </form>
    </Modal>
  )
}
