import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAppCtx } from '../app/AppContext'
import { api } from '../lib/net/api'
import { exportMasterKeyB64 } from '../lib/crypto/e2ee'
import { sealMasterKeyForDevice } from '../lib/crypto/qrTransfer'

// Экран подтверждения QR-входа на устройстве, где сессия уже есть.
//
// Открывается двумя путями: сканером внутри приложения (настройки → «Подключить
// устройство по QR») или ссылкой из QR в браузере телефона, где пользователь уже
// вошёл. Всегда показывает, ЧТО подтверждается — устройство и сеть запросившего —
// и не подтверждает ничего автоматически.
//
// Вместе с подтверждением телефон отдаёт Master Key, зашифрованный на эфемерный
// ключ нового устройства (lib/crypto/qrTransfer): сервер видит только конверт.

interface TicketRef {
  id?: string
  secret?: string
  code?: string
}

interface Preview {
  id: string
  ephPub: string
  device: string
  ip: string | null
  expiresAt: string
}

// Ссылка из QR: https://tarnveil.ru/#/qr?id=…&s=… (секрет — во фрагменте).
function parseQrPayload(text: string): { id: string; secret: string } | null {
  try {
    if (text.startsWith('tvqr1:')) {
      const [id, secret] = text.slice(6).split(':')
      return id && secret ? { id, secret } : null
    }
    const url = new URL(text)
    const queryStart = url.hash.indexOf('?')
    const query = new URLSearchParams(queryStart >= 0 ? url.hash.slice(queryStart + 1) : url.search)
    const id = query.get('id')
    const secret = query.get('s')
    return id && secret ? { id, secret } : null
  } catch {
    return null
  }
}

export default function QrApprovePage() {
  const { token } = useAppCtx()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const linkedId = params.get('id') ?? ''
  const linkedSecret = params.get('s') ?? ''

  const [preview, setPreview] = useState<Preview | null>(null)
  const [ticket, setTicket] = useState<TicketRef | null>(null)
  const [manualCode, setManualCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [keysTransferred, setKeysTransferred] = useState(false)
  const [scanning, setScanning] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setScanning(false)
  }, [])

  useEffect(() => () => stopCamera(), [stopCamera])

  const load = useCallback(
    async (data: TicketRef) => {
      setError('')
      setBusy(true)
      try {
        const found = (await api.qrLookup(data, token)) as Preview
        setPreview(found)
        setTicket(data)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Код входа не найден')
      } finally {
        setBusy(false)
      }
    },
    [token]
  )

  // Ссылка из QR, открытая в браузере телефона: секрет уже в адресе.
  useEffect(() => {
    if (!linkedId || !linkedSecret) return
    void load({ id: linkedId, secret: linkedSecret })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId, linkedSecret])

  // Сканер: камера уже разрешена для видеозвонков, отдельный плагин не нужен.
  useEffect(() => {
    if (!scanning) return
    const video = videoRef.current
    const stream = streamRef.current
    if (!video || !stream) return
    video.srcObject = stream
    void video.play().catch(() => {})

    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    let raf = 0
    let alive = true

    const loop = () => {
      if (!alive || !ctx) return
      if (video.readyState >= 2 && video.videoWidth) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const found = jsQR(image.data, image.width, image.height)
        if (found) {
          const parsed = parseQrPayload(found.data)
          if (parsed) {
            stopCamera()
            void load(parsed)
            return
          }
        }
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)

    return () => {
      alive = false
      cancelAnimationFrame(raf)
    }
  }, [scanning, load, stopCamera])

  async function startCamera() {
    setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })
      streamRef.current = stream
      setScanning(true)
    } catch {
      setError('Камера недоступна. Введите код с экрана вручную.')
    }
  }

  async function approve() {
    if (!ticket) return
    setBusy(true)
    setError('')
    try {
      // Ключи переносим, только если они есть в памяти этого устройства: после
      // перезагрузки без пароля Master Key недоступен, и вход пройдёт без них.
      const master = await exportMasterKeyB64()
      let envelope: string | null = null
      if (master && preview?.ephPub) {
        // id тикета в конверте (v2): сервер не сможет подменить конверт между
        // approve и claim — он откроется только этому сеансу входа.
        envelope = await sealMasterKeyForDevice(master, preview.ephPub, preview.id)
      }
      await api.qrApprove({ ...ticket, envelope }, token)
      setKeysTransferred(!!envelope)
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось подтвердить вход')
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setPreview(null)
    setTicket(null)
    setError('')
    setManualCode('')
    if (linkedId || linkedSecret) void navigate('/qr', { replace: true })
  }

  return (
    <main className="qr-approve">
      <h1>Подключить устройство по QR</h1>

      {done ? (
        <div className="qr-approve-card">
          <p className="qr-approve-lead">Готово — устройство входит в ваш аккаунт.</p>
          {!keysTransferred && (
            <p className="qr-approve-note">
              Ключи личной переписки не перенесены: на этом устройстве они были недоступны.
              Новый вход откроет их после входа с паролем или по коду восстановления.
            </p>
          )}
          <button type="button" className="primary" onClick={() => navigate('/')}>
            На главную
          </button>
        </div>
      ) : preview ? (
        <div className="qr-approve-card">
          <p className="qr-approve-lead">В ваш аккаунт пытается войти:</p>
          <div className="qr-approve-device">
            <b>{preview.device}</b>
            <span>{preview.ip ?? 'сеть скрыта'}</span>
          </div>
          <p className="qr-approve-warning">
            Если вы не начинали этот вход, отклоните: тот, кто показал QR-код, получит доступ
            к вашему аккаунту.
          </p>
          <div className="qr-approve-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void approve()}>
              {busy ? 'Подтверждаем…' : 'Подтвердить вход'}
            </button>
            <button type="button" className="ghost-btn" disabled={busy} onClick={reset}>
              Отклонить
            </button>
          </div>
          {error && <div className="error">{error}</div>}
        </div>
      ) : (
        <div className="qr-approve-card">
          <p className="qr-approve-lead">
            Наведите камеру на QR-код на экране компьютера — или введите код, который под ним.
          </p>
          <video
            ref={videoRef}
            className={`qr-approve-video${scanning ? '' : ' hidden'}`}
            muted
            playsInline
          />
          {!scanning && (
            <button type="button" className="primary" onClick={() => void startCamera()}>
              Включить камеру
            </button>
          )}
          <label className="qr-approve-label" htmlFor="qr-manual">
            Код с экрана
          </label>
          <input
            id="qr-manual"
            className="set-input"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value.toUpperCase())}
            placeholder="ABC-123"
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="ghost-btn"
            disabled={busy || manualCode.replace(/[^A-Z0-9]/gi, '').length < 6}
            onClick={() => void load({ code: manualCode })}
          >
            Подтвердить по коду
          </button>
          {error && <div className="error">{error}</div>}
        </div>
      )}
    </main>
  )
}
