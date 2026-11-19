import { useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Icon } from './ui/Icon'
import { copyText } from '../lib/ui'
import {
  extractRecoveryCode,
  SecretKeyExistsError,
  restoreSecretKeys,
  setupSecretKeys
} from '../lib/crypto/e2ee'

type Mode = 'create' | 'restore'

function secretRecoveryFile(code: string, username: string): string {
  return (
    '\uFEFF' +
    [
      'Код восстановления секретных чатов TarnVeil',
      '',
      `Пользователь: ${username}`,
      `Дата: ${new Date().toLocaleString('ru-RU')}`,
      '',
      code,
      '',
      'Этот код открывает резервную копию ключа секретных чатов.',
      'Он не даёт доступа к аккаунту и обычной переписке.',
      '',
      'Храните файл отдельно от устройства. Без кода секретную переписку',
      'на новом устройстве восстановить нельзя — сервер её не открывает.',
      ''
    ].join('\r\n')
  )
}

export default function SecretKeySetupModal({
  mode: initialMode,
  username,
  peerName,
  onClose,
  onReady
}: {
  mode: Mode
  username: string
  peerName: string
  onClose: () => void
  onReady: () => void
}) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const [freshCode, setFreshCode] = useState('')
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  async function create() {
    setBusy(true)
    setError('')
    try {
      const result = await setupSecretKeys()
      setFreshCode(result.recoveryCode)
    } catch (reason) {
      if (reason instanceof SecretKeyExistsError) {
        setMode('restore')
        setError('Ключ уже создан. Введите код восстановления, чтобы открыть его на этом устройстве.')
      } else {
        setError(reason instanceof Error ? reason.message : 'Не удалось создать ключ секретных чатов')
      }
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    setBusy(true)
    setError('')
    try {
      await restoreSecretKeys(code)
      onReady()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось восстановить ключ')
    } finally {
      setBusy(false)
    }
  }

  function download() {
    const blob = new Blob([secretRecoveryFile(freshCode, username)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-secret-recovery-${username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    setSaved(true)
  }

  async function pickFile(file: File | undefined) {
    if (!file) return
    const found = extractRecoveryCode(await file.text())
    if (!found) {
      setError('В этом файле не найден код восстановления')
      return
    }
    setError('')
    setCode(found)
  }

  if (freshCode) {
    return (
      <Modal
        title="Ключ секретных чатов создан"
        onClose={() => {
          if (!saved && !window.confirm('Код восстановления не сохранён. Закрыть без копии?')) return
          onClose()
        }}
        closeOnBackdrop={false}
        width={460}
      >
        <p className="e2ee-verify-text">
          Сохраните код восстановления. Он понадобится, чтобы открыть секретный чат на новом
          устройстве. На сервере кода нет, и восстановить его нельзя.
        </p>
        <code className="auth-recovery-code">{freshCode}</code>
        <div className="auth-recovery-actions">
          <button type="button" className="primary" onClick={download}>
            Сохранить файл
          </button>
          <button
            type="button"
            className="auth-guest-btn"
            onClick={async () => {
              await copyText(freshCode)
              setCopied(true)
            }}
          >
            {copied ? 'Скопировано' : 'Скопировать код'}
          </button>
        </div>
        <label className="ms-secret-confirm">
          <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          <span>Я сохранил код. Понимаю, что без него секретную переписку не восстановить.</span>
        </label>
        <div className="e2ee-verify-actions">
          <button type="button" className="primary small" disabled={!saved} onClick={onReady}>
            Готово
          </button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal
      title={mode === 'create' ? 'Секретный чат' : 'Восстановление секретного чата'}
      onClose={onClose}
      width={460}
    >
      <p className="e2ee-verify-text">
        {mode === 'create'
          ? `Секретный чат с ${peerName} будет шифроваться отдельным ключом. Администратор сервиса не сможет его открыть.`
          : 'Введите код восстановления секретных чатов, сохранённый при настройке на другом устройстве.'}
      </p>

      {error && <div className="ms-secret-error">{error}</div>}

      {mode === 'restore' ? (
        <>
          <input
            ref={fileInput}
            type="file"
            accept=".txt,text/plain"
            hidden
            onChange={(event) => {
              void pickFile(event.target.files?.[0])
              event.target.value = ''
            }}
          />
          <button type="button" className="link ms-secret-file" onClick={() => fileInput.current?.click()}>
            Загрузить файл с кодом
          </button>
          <input
            className="ms-secret-input"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"
            autoComplete="off"
            spellCheck={false}
          />
          <div className="e2ee-verify-actions">
            <button type="button" className="primary small" disabled={busy || !code.trim()} onClick={restore}>
              {busy ? 'Проверяем…' : 'Восстановить'}
            </button>
            <button type="button" className="small" disabled={busy} onClick={() => { setMode('create'); setError('') }}>
              Создать новый
            </button>
          </div>
          <p className="ms-secret-hint">
            «Создать новый» сработает только если ключ ещё не создан. Если он уже есть, нужен
            сохранённый код.
          </p>
        </>
      ) : (
        <>
          <ul className="ms-secret-list">
            <li>Сервер не получит ключ и не сможет прочитать секретный чат.</li>
            <li>Код восстановления показывается один раз. Сохраните его в менеджере паролей или файле.</li>
            <li>У собеседника тоже должен быть ключ секретных чатов.</li>
          </ul>
          <div className="e2ee-verify-actions">
            <button type="button" className="primary small" disabled={busy} onClick={create}>
              {busy ? 'Создаём…' : 'Создать ключ'}
            </button>
            <button type="button" className="small" disabled={busy} onClick={() => { setMode('restore'); setError('') }}>
              <Icon name="lock" size={12} /> У меня есть код
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
