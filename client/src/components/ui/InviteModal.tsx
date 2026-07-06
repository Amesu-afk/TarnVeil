import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import Modal from './Modal'
import { api, appOrigin } from '../../lib/api'

// Общая модалка приглашения — используется и из CommunityLayout (меню "..."), и из Overview
// (кнопка на баннере). Код + ссылка + QR генерируются от одного и того же api.createInvite.
export default function InviteModal({
  serverId,
  token,
  onClose,
}: {
  serverId: string
  token: string
  onClose: () => void
}) {
  const [code, setCode] = useState('')
  const [maxUses, setMaxUses] = useState(0)
  const [expiresIn, setExpiresIn] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState('')

  async function generate(nextMaxUses = maxUses, nextExpiresIn = expiresIn) {
    setBusy(true)
    setCopied(null)
    try {
      const r = await api.createInvite(serverId, token, { maxUses: nextMaxUses, expiresIn: nextExpiresIn })
      setCode(r.code)
    } catch {
      setCode('—')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    generate(0, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const link = code && code !== '—' ? `${appOrigin()}/#/join/${code}` : ''

  useEffect(() => {
    if (!link) {
      setQrDataUrl('')
      return
    }
    let cancelled = false
    QRCode.toDataURL(link, { width: 200, margin: 1 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [link])

  function copy(what: 'code' | 'link') {
    navigator.clipboard
      ?.writeText(what === 'code' ? code : link)
      .then(() => setCopied(what))
      .catch(() => {})
  }

  return (
    <Modal title="Пригласить в сообщество" onClose={onClose} width={420}>
      <p className="cmu-invite-text">Поделитесь ссылкой, QR-кодом или кодом — по ним можно вступить.</p>

      <div className="cmu-set-field" style={{ marginTop: 12 }}>
        <label className="cmu-set-label">МАКСИМУМ ИСПОЛЬЗОВАНИЙ</label>
        <select
          className="cmu-set-input"
          value={maxUses}
          onChange={(e) => {
            const v = Number(e.target.value)
            setMaxUses(v)
            generate(v, expiresIn)
          }}
        >
          <option value={0}>Без ограничений</option>
          <option value={1}>1 использование</option>
          <option value={5}>5 использований</option>
          <option value={10}>10 использований</option>
          <option value={25}>25 использований</option>
          <option value={50}>50 использований</option>
          <option value={100}>100 использований</option>
        </select>
      </div>
      <div className="cmu-set-field">
        <label className="cmu-set-label">ИСТЕКАЕТ ЧЕРЕЗ</label>
        <select
          className="cmu-set-input"
          value={expiresIn}
          onChange={(e) => {
            const v = Number(e.target.value)
            setExpiresIn(v)
            generate(maxUses, v)
          }}
        >
          <option value={0}>Никогда</option>
          <option value={1800}>30 минут</option>
          <option value={3600}>1 час</option>
          <option value={21600}>6 часов</option>
          <option value={43200}>12 часов</option>
          <option value={86400}>24 часа</option>
          <option value={604800}>7 дней</option>
        </select>
      </div>

      <button type="button" className="fr-btn" onClick={() => generate()} disabled={busy} style={{ marginBottom: 16 }}>
        Сгенерировать новую ссылку
      </button>

      {qrDataUrl && (
        <div className="cmu-invite-qr">
          <img src={qrDataUrl} alt="QR-код приглашения" width={160} height={160} />
        </div>
      )}

      <div className="cmu-invite-code">
        <code>{code || 'генерируем…'}</code>
        <button className="cm-rp-btn primary" onClick={() => copy('code')} disabled={!code}>
          {copied === 'code' ? 'Скопировано ✓' : 'Код'}
        </button>
      </div>
      <div className="cmu-invite-code link">
        <code>{link || '—'}</code>
        <button className="cm-rp-btn primary" onClick={() => copy('link')} disabled={!link}>
          {copied === 'link' ? 'Скопировано ✓' : 'Ссылка'}
        </button>
      </div>
    </Modal>
  )
}
