import { useState, type FormEvent } from 'react'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { useAppData } from '../app/AppData'
import './add-friend.css'

// Отправка заявки в друзья по логину. Вынесено из «Друзей» отдельным компонентом,
// потому что открывается ещё и с «Главной» — держать две копии одной формы значит
// однажды поправить только одну из них.
export default function AddFriendModal({ onClose }: { onClose: () => void }) {
  const data = useAppData()
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      const result = await data.addFriend(name)
      setMsg({ ok: result.ok, text: result.message })
      if (result.ok) setName('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Добавить друга" onClose={onClose}>
      <form className="af-form" onSubmit={submit}>
        <label htmlFor="af-login">Логин пользователя</label>
        <input
          id="af-login"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="например, alex"
        />
        {msg && <div className={cx('af-msg', msg.ok ? 'ok' : 'err')}>{msg.text}</div>}
        <button type="submit" className="af-submit primary" disabled={busy || !name.trim()}>
          <Icon name="user-plus" size={16} /> {busy ? 'Отправляем…' : 'Отправить заявку'}
        </button>
      </form>
    </Modal>
  )
}
