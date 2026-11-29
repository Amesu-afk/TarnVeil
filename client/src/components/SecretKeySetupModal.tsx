import { useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Icon } from './ui/Icon'
import { copyText } from '../lib/ui'
import {
  extractRecoveryCode,
  SecretKeyExistsError,
  SecretSetupResumeError,
  commitSecretKeys,
  prepareSecretKeys,
  restoreSecretKeys,
  secretRecoveryCodeFileContents,
  secureStorage
} from '../lib/crypto/e2ee'

type Mode = 'create' | 'restore'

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
  const [resumePending, setResumePending] = useState(false)
  const [resumeCode, setResumeCode] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  async function create() {
    setBusy(true)
    setError('')
    setSaved(false)
    setCopied(false)
    setResumePending(false)
    setResumeCode('')
    try {
      const result = await prepareSecretKeys()
      setFreshCode(result.recoveryCode)
    } catch (reason) {
      if (reason instanceof SecretKeyExistsError) {
        setMode('restore')
        setError('Ключ уже создан. Введите ключ восстановления секретных чатов, чтобы открыть его на этом устройстве.')
      } else if (reason instanceof SecretSetupResumeError) {
        setResumePending(true)
        setError('Настройка секретных чатов подготовлена, но не опубликована. Введите сохранённый код восстановления, чтобы продолжить.')
      } else {
        setError(reason instanceof Error ? reason.message : 'Не удалось создать ключ секретных чатов')
      }
    } finally {
      setBusy(false)
    }
  }

  async function resumePreparation() {
    if (busy || !resumeCode.trim()) return
    setBusy(true)
    setError('')
    try {
      const result = await prepareSecretKeys(resumeCode)
      setResumeCode('')
      setResumePending(false)
      setSaved(false)
      setCopied(false)
      setFreshCode(result.recoveryCode)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось продолжить подготовку ключа секретных чатов')
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (busy || !saved || !currentPassword) return
    const password = currentPassword
    // Пароль нужен только для этого запроса: не держим его в state во время
    // сети и не возвращаем после ошибки — retry требует повторного ввода.
    setCurrentPassword('')
    setBusy(true)
    setError('')
    try {
      await commitSecretKeys(password)
      onReady()
    } catch (reason) {
      if (reason instanceof SecretKeyExistsError) {
        // Сервер уже опубликовал другой ключ. Этот локальный pending ему не
        // соответствует — продолжать retry бессмысленно, нужен сохранённый код.
        setFreshCode('')
        setSaved(false)
        setMode('restore')
        setError('На сервере уже создан другой ключ секретных чатов. Введите его ключ восстановления, чтобы открыть его на этом устройстве.')
      } else {
        // Код и pending остаются прежними; кнопка позволяет повторить ту же
        // публикацию без генерации новой пары.
        setError(reason instanceof Error ? reason.message : 'Не удалось опубликовать ключ секретных чатов')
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
    const blob = new Blob([secretRecoveryCodeFileContents(freshCode, username)], { type: 'text/plain;charset=utf-8' })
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
      setError('В этом файле не найден ключ восстановления секретных чатов')
      return
    }
    setError('')
    setCode(found)
  }

  if (freshCode) {
    return (
      <Modal
        title="Сохраните ключ секретных чатов"
        onClose={() => {
          // До публикации окно не закрываем: иначе локальный pending останется
          // без доступного экрана retry, а собеседник не увидит опубликованный ключ.
          setError('Сначала сохраните ключ и опубликуйте его.')
        }}
        closeOnBackdrop={false}
        width={460}
      >
        <p className="e2ee-verify-text">
          Ключ подготовлен, но ещё не опубликован. Сохраните ключ восстановления и подтвердите это —
          затем опубликуйте ключ секретных чатов. На сервере самого кода нет.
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
          <input type="checkbox" checked={saved} disabled={busy} onChange={(event) => setSaved(event.target.checked)} />
          <span>Я сохранил ключ. Понимаю, что без него секретную переписку не восстановить.</span>
        </label>
        <input
          className="ms-secret-input"
          aria-label="Текущий пароль"
          type="password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          placeholder="Текущий пароль"
          autoComplete="current-password"
          disabled={busy}
        />
        {error && <div className="ms-secret-error" role="alert">{error}</div>}
        <div className="e2ee-verify-actions">
          <button type="button" className="primary small" disabled={!saved || !currentPassword || busy} onClick={publish}>
            {busy ? 'Публикуем…' : error ? 'Повторить публикацию' : 'Опубликовать ключ'}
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
          : 'Введите ключ восстановления секретных чатов, сохранённый при настройке на другом устройстве.'}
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
      ) : resumePending ? (
        <>
          <p className="e2ee-verify-text">
            После перезагрузки код восстановления не остаётся в памяти приложения. Введите сохранённый
            код — он проверит локальный ключ и позволит опубликовать ту же самую настройку.
          </p>
          <input
            className="ms-secret-input"
            aria-label="Сохранённый код восстановления"
            value={resumeCode}
            onChange={(event) => setResumeCode(event.target.value)}
            placeholder="xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
          />
          <div className="e2ee-verify-actions">
            <button type="button" className="primary small" disabled={busy || !resumeCode.trim()} onClick={resumePreparation}>
              {busy ? 'Проверяем…' : 'Продолжить подготовку'}
            </button>
          </div>
        </>
      ) : (
        <>
          <ul className="ms-secret-list">
            <li>Сервер не получит ключ и не сможет прочитать секретный чат.</li>
            <li>Ключ восстановления секретных чатов показывается один раз. Сохраните его в менеджере паролей или файле.</li>
            <li>У собеседника тоже должен быть ключ секретных чатов.</li>
            {/* М4 (аудит 2026-11-29): честное объявление ограничения веба. Без ОС-моста
                (Electron safeStorage / Tauri DPAPI / Android Keystore) ключ лежит в
                локальном хранилище браузера открытым — E2EE от этого не перестает быть
                E2EE относительно сервера, но XSS или чужой доступ к профилю браузера
                читают ключ. Скрывать это было бы хуже. */}
            {!secureStorage() && (
              <li>В браузере ключ хранится в локальном хранилище без защиты операционной системы. В приложениях для Windows и Android он закрыт системным хранилищем — для секретных чатов оно надёжнее.</li>
            )}
          </ul>
          <div className="e2ee-verify-actions">
            <button type="button" className="primary small" disabled={busy} onClick={create}>
              {busy ? 'Готовим…' : 'Создать ключ'}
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
