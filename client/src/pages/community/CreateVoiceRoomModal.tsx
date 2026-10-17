import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { useAppCtx } from '../../app/AppContext'
import { api } from '../../lib/net/api'

export default function CreateVoiceRoomModal({ serverId, onClose, onCreated }: {
  serverId: string
  onClose: () => void
  onCreated: () => void
}) {
  const { token } = useAppCtx()
  const fieldId = useId()
  const field = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const submitting = useRef(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    mounted.current = true
    field.current?.focus()
    return () => { mounted.current = false }
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await api.createChannel(serverId, name.trim(), token, 'voice')
      if (!mounted.current) return
      onCreated()
      onClose()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Не удалось создать')
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return <Modal title="Новая голосовая комната" onClose={onClose} portal>
    <form className="cm-form" onSubmit={(event) => { void submit(event) }} aria-busy={busy}>
      <label htmlFor={fieldId}>Название</label>
      <input ref={field} id={fieldId} value={name} onChange={(event) => setName(event.target.value)} placeholder="Например, Общий голос" maxLength={80} disabled={busy} />
      {error && <div className="cm-msg err" role="alert">{error}</div>}
      <button type="submit" className="cm-rp-btn primary cm-form-submit" disabled={busy || !name.trim()}><Icon name="plus" size={16} />Создать комнату</button>
    </form>
  </Modal>
}
