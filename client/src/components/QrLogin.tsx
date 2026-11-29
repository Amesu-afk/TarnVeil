import { useCallback, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { api, appOrigin } from '../lib/net/api'
import { activate, adoptMasterKeyB64 } from '../lib/crypto/e2ee'
import { generateDeviceKeypair, openMasterKeyEnvelope, type DeviceKeypair } from '../lib/crypto/qrTransfer'

// Вход по QR-коду: десктоп показывает QR, телефон подтверждает, десктоп забирает
// сессию. Вместе с сессией телефон присылает Master Key, зашифрованный на наш
// эфемерный ECDH-ключ, — иначе личная переписка осталась бы под замком.
// Схема и границы — docs/qr-login-draft.md.

interface QrUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  isGuest?: boolean
  mustChangePassword?: boolean
  isAdmin?: boolean
}

interface QrSession {
  id: string
  secret: string
  shortCode: string
  expiresAt: number
}

type Phase = 'starting' | 'waiting' | 'confirmed' | 'expired' | 'error' | 'warning'

function formatCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`
}

export default function QrLogin({
  onDone,
}: {
  onDone: (token: string, user: QrUser, mediaToken: string | null) => void
}) {
  const [phase, setPhase] = useState<Phase>('starting')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [ticket, setTicket] = useState<QrSession | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(120)
  const [error, setError] = useState('')
  const pairRef = useRef<DeviceKeypair | null>(null)
  // Завершение входа после предупреждения о неперенесённом ключе.
  const pendingDoneRef = useRef<(() => void) | null>(null)
  const aliveRef = useRef(true)
  // StrictMode в разработке монтирует компонент дважды: без этого счётчика
  // запоздавший ответ первого start перетирал бы тикет, который видит человек.
  const runRef = useRef(0)

  // Завершение входа: забрать тикет, поднять ключи и отдать сессию приложению.
  const finish = useCallback(
    async (current: QrSession) => {
      try {
        const claimed = await api.qrClaim(current.id, current.secret)
        if (!aliveRef.current) return
        activate(claimed.token, claimed.user.id)
        let transferFailed = false
        if (claimed.envelope && pairRef.current) {
          // v2-конверт обязан принадлежать ЭТОМУ сеансу: подменный envelope от
          // сервера (между approve и claim) не откроется чужому тикету.
          const master = await openMasterKeyEnvelope(claimed.envelope, pairRef.current.privateKey, current.id)
          if (master) {
            // Конверт открылся, но ключ ещё должен совпасть с опубликованным и
            // сохраниться в защищённом хранилище. Любой отказ — та же потеря
            // E2EE-истории, о которой нужно предупредить до завершения входа.
            transferFailed = !(await adoptMasterKeyB64(master))
          } else transferFailed = true
        }
        const done = () => onDone(claimed.token, claimed.user, claimed.mediaToken ?? null)
        if (transferFailed) {
          pendingDoneRef.current = done
          setPhase('warning')
          return
        }
        done()
      } catch (err) {
        if (!aliveRef.current) return
        setError(err instanceof Error ? err.message : 'Не удалось завершить вход')
        setPhase('error')
      }
    },
    [onDone]
  )

  const start = useCallback(async () => {
    const run = ++runRef.current
    setPhase('starting')
    setError('')
    setQrDataUrl('')
    setTicket(null)
    try {
      const pair = await generateDeviceKeypair()
      pairRef.current = pair
      const started = await api.qrStart(pair.publicKeyB64)
      if (run !== runRef.current || !aliveRef.current) return
      const session: QrSession = {
        id: started.id,
        secret: started.secret,
        shortCode: started.shortCode,
        expiresAt: Date.parse(started.expiresAt),
      }
      // Секрет живёт во фрагменте адреса (#) и на сервер не уходит. Телефон
      // читает его сканером или открывает ссылку в браузере со своей сессией.
      const url = `${appOrigin()}/#/qr?id=${encodeURIComponent(session.id)}&s=${encodeURIComponent(session.secret)}`
      const image = await QRCode.toDataURL(url, {
        width: 232,
        margin: 1,
        color: { dark: '#181818', light: '#ffffff' },
      })
      if (run !== runRef.current || !aliveRef.current) return
      setTicket(session)
      setQrDataUrl(image)
      setPhase('waiting')
    } catch (err) {
      if (run !== runRef.current || !aliveRef.current) return
      setError(err instanceof Error ? err.message : 'Не удалось создать код входа')
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    void start()
    return () => {
      aliveRef.current = false
    }
  }, [start])

  useEffect(() => {
    if (phase !== 'waiting' || !ticket) return
    let stopped = false

    const tick = () => {
      const left = Math.max(0, Math.ceil((ticket.expiresAt - Date.now()) / 1000))
      setSecondsLeft(left)
      if (left === 0) {
        stopped = true
        setPhase('expired')
      }
    }
    tick()
    const timer = setInterval(tick, 1000)

    const poll = setInterval(() => {
      if (stopped) return
      void api
        .qrStatus(ticket.id, ticket.secret)
        .then((status) => {
          if (stopped || status.status !== 'approved') return
          stopped = true
          clearInterval(timer)
          clearInterval(poll)
          setPhase('confirmed')
          void finish(ticket)
        })
        .catch(() => {
          /* 404/410 — тикет протух: таймер сам переведёт экран в «истёк» */
        })
    }, 2000)

    return () => {
      stopped = true
      clearInterval(timer)
      clearInterval(poll)
    }
  }, [phase, ticket, finish])

  if (phase === 'confirmed') {
    return (
      <div className="auth-qr-panel">
        <p className="auth-qr-status">Подтверждено. Входим…</p>
      </div>
    )
  }

  if (phase === 'expired') {
    return (
      <div className="auth-qr-panel">
        <p className="auth-qr-status">Код истёк — это нормально, он живёт две минуты.</p>
        <button type="button" className="primary" onClick={() => void start()}>
          Обновить QR-код
        </button>
      </div>
    )
  }

  if (phase === 'warning') {
    return (
      <div className="auth-qr-panel">
        <p className="auth-qr-status">Вход выполнен, но ключ переписки не перенёсся.</p>
        <p className="auth-qr-hint">
          Старая зашифрованная переписка на этом устройстве недоступна, пока вы не
          введёте код восстановления аккаунта в настройках. Новые сообщения работают
          как обычно; ключ секретных чатов QR-вход не переносит.
        </p>
        <button type="button" className="primary" onClick={() => pendingDoneRef.current?.()}>
          Продолжить
        </button>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div className="auth-qr-panel">
        <div className="error" role="alert">
          {error || 'Не удалось войти по QR-коду'}
        </div>
        <button type="button" className="primary" onClick={() => void start()}>
          Попробовать снова
        </button>
      </div>
    )
  }

  return (
    <div className="auth-qr-panel">
      {qrDataUrl ? (
        <img
          className="auth-qr-image"
          src={qrDataUrl}
          alt="QR-код для входа с телефона"
          width={232}
          height={232}
        />
      ) : (
        <div className="auth-qr-placeholder">Готовим QR-код…</div>
      )}
      <p className="auth-qr-hint">
        Откройте TarnVeil на телефоне, где вы уже вошли: «Настройки → Подключить устройство по QR»,
        затем отсканируйте код. Ключи личной переписки перенесутся с телефона.
      </p>
      {ticket && (
        <>
          <p className="auth-qr-code">
            Код для ввода вручную: <b>{formatCode(ticket.shortCode)}</b>
          </p>
          <p className="auth-qr-timer">
            Действует {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
          </p>
        </>
      )}
      <button type="button" className="link" onClick={() => void start()}>
        Обновить код
      </button>
    </div>
  )
}
