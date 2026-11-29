import { useEffect, useState } from 'react'
import Modal from './ui/Modal'
import { copyText } from '../lib/ui'
import { safetyCode } from '../lib/crypto/e2ee'
import { escrowEnabled } from '../lib/crypto/escrowKey'

// Отметка «сверено» лежит локально и хранит САМ код: если ключ собеседника сменится
// (новое устройство, сброс пароля или подмена сервером), код станет другим и сверка
// автоматически перестанет считаться пройденной — ровно то поведение, которое нужно.
function verifiedKey(meId: string, peerId: string, thread: 'main' | 'secret' = 'main'): string {
  return `e2eeVerified:${meId}:${peerId}${thread === 'secret' ? ':secret' : ''}`
}

export function readVerifiedCode(meId: string, peerId: string, thread: 'main' | 'secret' = 'main'): string | null {
  try {
    return localStorage.getItem(verifiedKey(meId, peerId, thread))
  } catch {
    return null
  }
}

// Последний код, который мы вообще видели в этом диалоге — пишется сам, без всякой сверки.
// Нужен именно для того, чтобы заметить СМЕНУ ключа: сверку делают единицы, а предупредить
// о подмене надо всех.
function seenKey(meId: string, peerId: string, thread: 'main' | 'secret' = 'main'): string {
  return `e2eeSeenCode:${meId}:${peerId}${thread === 'secret' ? ':secret' : ''}`
}

export function readSeenCode(meId: string, peerId: string, thread: 'main' | 'secret' = 'main'): string | null {
  try {
    return localStorage.getItem(seenKey(meId, peerId, thread))
  } catch {
    return null
  }
}

export function rememberSeenCode(
  meId: string,
  peerId: string,
  code: string,
  thread: 'main' | 'secret' = 'main'
): void {
  try {
    localStorage.setItem(seenKey(meId, peerId, thread), code)
  } catch {
    /* приватный режим — просто не запомним, предупреждение придёт снова */
  }
}

// Модалка «сверить шифрование»: показывает код безопасности пары и даёт отметить,
// что он совпал у собеседника. Открывается кликом по замку в шапке диалога.
export default function E2eeVerifyModal({
  meId,
  peerId,
  peerName,
  thread = 'main',
  onClose,
  onVerifiedChange,
}: {
  meId: string
  peerId: string
  peerName: string
  thread?: 'main' | 'secret'
  onClose: () => void
  onVerifiedChange: (verified: boolean) => void
}) {
  const [code, setCode] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [verifiedCode, setVerifiedCode] = useState<string | null>(() => readVerifiedCode(meId, peerId, thread))
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    safetyCode(peerId, thread)
      .then((c) => {
        if (!alive) return
        if (c) setCode(c)
        else setFailed(true)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [peerId, thread])

  const verified = !!code && verifiedCode === code

  function markVerified() {
    if (!code) return
    try {
      localStorage.setItem(verifiedKey(meId, peerId, thread), code)
    } catch {
      /* приватный режим — отметка не переживёт перезагрузку, но окно отработает */
    }
    setVerifiedCode(code)
    onVerifiedChange(true)
  }

  function resetVerified() {
    try {
      localStorage.removeItem(verifiedKey(meId, peerId, thread))
    } catch {
      /* см. выше */
    }
    setVerifiedCode(null)
    onVerifiedChange(false)
  }

  return (
    <Modal title="Проверка шифрования" onClose={onClose} width={420}>
      <p className="e2ee-verify-text">
        Продиктуйте этот код {peerName} по видеосвязи или при встрече. Если он совпал — сервер ключи не
        подменил. Не совпал — кто-то вмешался, и писать в этот диалог не стоит.
      </p>

      {/* С включённым восстановлением обещание «читаете только вы двое» перестаёт быть
          правдой, и умолчать об этом нельзя: человек принимает решение, о чём здесь писать. */}
      {escrowEnabled() && thread === 'main' && (
        <p className="e2ee-verify-note">
          Восстановление доступа включено: администратор может вернуть вам переписку, если вы забудете
          пароль, — а значит, технически может её и прочитать. Сервер сам по себе этого не может:
          ключ восстановления хранится вне его. Собственный код восстановления добавляет ещё один
          способ вернуть доступ, но не отключает административное восстановление.
        </p>
      )}

      {failed ? (
        <div className="e2ee-verify-empty">
          Код недоступен: у вас или у собеседника нет ключа шифрования на этом устройстве.
        </div>
      ) : (
        <div className="e2ee-verify-code">{code ?? 'считаем…'}</div>
      )}

      {verified && <div className="e2ee-verify-ok">Код сверен ✓</div>}

      <div className="e2ee-verify-actions">
        <button
          type="button"
          className="primary small"
          disabled={!code || verified}
          onClick={markVerified}
        >
          {verified ? 'Уже сверено' : 'Код совпал'}
        </button>
        <button
          type="button"
          className="small"
          disabled={!code}
          onClick={async () => {
            if (code && (await copyText(code))) setCopied(true)
          }}
        >
          {copied ? 'Скопировано ✓' : 'Скопировать'}
        </button>
        {verified && (
          <button type="button" className="small" onClick={resetVerified}>
            Сбросить
          </button>
        )}
      </div>
    </Modal>
  )
}
