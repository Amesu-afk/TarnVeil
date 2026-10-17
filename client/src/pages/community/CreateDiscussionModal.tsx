import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import Modal from '../../components/ui/Modal'
import { useAppCtx } from '../../app/AppContext'
import { api } from '../../lib/net/api'
import './discussions.css'

export default function CreateDiscussionModal({ serverId, onClose, onCreated }: {
  serverId: string
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const { token } = useAppCtx()
  const fieldId = useId()
  const field = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    mounted.current = true
    field.current?.focus()
    return () => { mounted.current = false }
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await api.createDiscussion(serverId, { title: title.trim() }, token)
      if (!mounted.current) return
      onClose()
      onCreated(result.id)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Не удалось создать')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return <Modal title="Новый текстовый канал" onClose={onClose} portal>
    <form className="ds-form" onSubmit={(event) => { void submit(event) }}>
      <label htmlFor={`${fieldId}-title`}>Название</label>
      <input ref={field} id={`${fieldId}-title`} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Например, общее" maxLength={120} />
      {error && <div className="cm-msg err" role="alert">{error}</div>}
      <button type="submit" className="ds-new ds-form-submit" disabled={busy || !title.trim()}>Создать канал</button>
    </form>
  </Modal>
}
