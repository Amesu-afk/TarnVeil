import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import Modal from './Modal'
import Avatar from './Avatar'
import { api, appOrigin } from '../../lib/net/api'
import { copyText, cx } from '../../lib/ui'
import { useAppData } from '../../app/AppData'

// Общая модалка приглашения — используется и из CommunityLayout (меню "..."), и из Overview
// (кнопка на баннере). Код + ссылка + QR генерируются от одного и того же api.createInvite.
export default function InviteModal({
  serverId,
  memberIds,
  token,
  onClose,
}: {
  serverId: string
  memberIds: string[]
  token: string
  onClose: () => void
}) {
  const { friends, nameOf, online, sendDm } = useAppData()
  const [code, setCode] = useState('')
  const [maxUses, setMaxUses] = useState(0)
  const [expiresIn, setExpiresIn] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState('')
  // Кому уже отправили приглашение в личку: id друга → состояние кнопки
  const [invited, setInvited] = useState<Record<string, 'sending' | 'ok' | 'err'>>({})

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
    void generate(0, 0)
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

  async function copy(what: 'code' | 'link') {
    const ok = await copyText(what === 'code' ? code : link)
    if (ok) setCopied(what)
  }

  // «Собрать своих»: те друзья, кого в сообществе ещё нет. Список участников приходит
  // пропом — он уже загружен там, откуда модалку открыли.
  const invitable = useMemo(() => {
    const inside = new Set(memberIds)
    return friends.filter((f) => !inside.has(f.id))
  }, [friends, memberIds])

  // Приглашение уходит обычным личным сообщением: адресат получает его в переписке
  // и в push. Никого не добавляем без спроса — человек сам решает, вступать ли
  // (в отличие от «Добавить участников» в разделе участников).
  //
  // Шлём ОДНУ ссылку, без сопроводительной фразы: в переписке из неё вырастает карточка
  // приглашения (см. lib/inviteLink), где и так написано, куда зовут и сколько там людей, —
  // «Приглашаю тебя в сообщество «X»» над ней просто повторяло бы её заголовок.
  async function invite(friend: (typeof friends)[number]) {
    if (!link) return
    setInvited((prev) => ({ ...prev, [friend.id]: 'sending' }))
    try {
      await sendDm(friend, link)
      setInvited((prev) => ({ ...prev, [friend.id]: 'ok' }))
    } catch {
      setInvited((prev) => ({ ...prev, [friend.id]: 'err' }))
    }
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
            void generate(v, expiresIn)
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
            void generate(maxUses, v)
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
        <button className="cmu-invite-copy" onClick={() => copy('code')} disabled={!code}>
          {copied === 'code' ? 'Скопировано ✓' : 'Код'}
        </button>
      </div>
      <div className="cmu-invite-code link">
        <code>{link || '—'}</code>
        <button className="cmu-invite-copy" onClick={() => copy('link')} disabled={!link}>
          {copied === 'link' ? 'Скопировано ✓' : 'Ссылка'}
        </button>
      </div>

      {friends.length > 0 && (
        <div className="cmu-invite-friends">
          <label className="cmu-set-label">ПОЗВАТЬ ДРУЗЕЙ</label>
          {invitable.length === 0 ? (
            <p className="cmu-invite-text">Все ваши друзья уже здесь.</p>
          ) : (
            <div className="cmu-invite-friend-list">
              {invitable.map((f) => {
                const state = invited[f.id]
                return (
                  <div className="cmu-invite-friend" key={f.id}>
                    <Avatar name={nameOf(f)} url={f.avatarUrl} size={32} online={online.has(f.id)} />
                    <span className="cmu-invite-friend-name">{nameOf(f)}</span>
                    <button
                      type="button"
                      className={cx('cmu-invite-ask', state === 'ok' && 'done')}
                      onClick={() => void invite(f)}
                      disabled={!link || state === 'sending' || state === 'ok'}
                    >
                      {state === 'ok'
                        ? 'Отправлено ✓'
                        : state === 'sending'
                          ? 'Отправляем…'
                          : state === 'err'
                            ? 'Ещё раз'
                            : 'Позвать'}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
