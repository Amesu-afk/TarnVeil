import { useEffect, useState } from 'react'
import Avatar from '../components/ui/Avatar'
import { confirmDialog } from '../components/ui/Dialogs'
import { useAppCtx } from '../app/AppContext'
import { api, appOrigin } from '../lib/net/api'
import { copyText } from '../lib/ui'
import { privacyPolicyPath, useLanguage } from '../i18n/LanguageProvider'
import {
  hasSecretKeysLocally,
  rotateSecretRecoveryCode,
  secretRecoveryCodeFileContents
} from '../lib/crypto/e2ee'

interface BlockedUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
}

// Вкладка «Приватность» настроек: заблокированные пользователи и код
// восстановления секретных чатов. Вынесена из SettingsModal целиком,
// включая загрузку списка и состояние перевыпуска кода.
export default function SettingsPrivacyPanel() {
  const { user, token } = useAppCtx()
  const { language } = useLanguage()

  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null)

  // Ключ секретных чатов на этом устройстве: без него перевыпуск кода восстановления
  // недоступен — бэкап пересобирается из SMK, которого локально нет.
  const [secretKeysHere, setSecretKeysHere] = useState<boolean | null>(null)
  const [rotatingSecret, setRotatingSecret] = useState(false)
  const [secretCodeError, setSecretCodeError] = useState('')
  const [rotatedSecretCode, setRotatedSecretCode] = useState('')
  const [secretCodeCopied, setSecretCodeCopied] = useState(false)

  // Панель монтируется только на вкладке приватности — эффекты разовые при заходе.
  useEffect(() => {
    let cancelled = false
    void hasSecretKeysLocally()
      .then((has) => !cancelled && setSecretKeysHere(has))
      .catch(() => !cancelled && setSecretKeysHere(false))
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    api
      .listBlocks(token)
      .then((r) => setBlocked(r.blocked))
      .catch(() => setBlocked([]))
  }, [token])

  async function rotateSecretCode() {
    if (rotatingSecret) return
    if (!(await confirmDialog({ title: 'Перевыпустить код восстановления?', message: 'Старый код перестанет работать. Новый код показываем один раз — сохраните его.', confirmLabel: 'Перевыпустить' }))) return
    setRotatingSecret(true)
    setSecretCodeError('')
    try {
      setRotatedSecretCode(await rotateSecretRecoveryCode())
      setSecretCodeCopied(false)
    } catch (error) {
      setSecretCodeError(error instanceof Error ? error.message : 'Не удалось перевыпустить код')
    } finally {
      setRotatingSecret(false)
    }
  }

  function downloadSecretCode() {
    const blob = new Blob([secretRecoveryCodeFileContents(rotatedSecretCode, user.username)], {
      type: 'text/plain;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-secret-recovery-${user.username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  async function unblock(id: string) {
    try {
      await api.unblockUser(id, token)
      setBlocked((prev) => prev?.filter((u) => u.id !== id) ?? null)
    } catch {
      /* игнор */
    }
  }

  return (
    <div className="settings-panel">
      <label className="settings-label">Заблокированные пользователи</label>
      {blocked === null && <div className="settings-hint">Загрузка…</div>}
      {blocked !== null && blocked.length === 0 && (
        <div className="settings-hint">Вы никого не заблокировали</div>
      )}
      {blocked !== null && blocked.length > 0 && (
        <div className="admin-user-list">
          {blocked.map((u) => (
            <div className="admin-user-row" key={u.id}>
              <Avatar name={u.displayName || u.username} url={u.avatarUrl} size={32} />
              <div className="au-meta">
                <div className="au-name">{u.displayName || u.username}</div>
                <div className="au-stats">@{u.username}</div>
              </div>
              <button className="ghost-btn small" onClick={() => unblock(u.id)}>
                Разблокировать
              </button>
            </div>
          ))}
        </div>
      )}

      <label className="settings-label">Секретные чаты</label>
      {secretKeysHere === null && (
        <div className="settings-hint">Проверяем ключ на этом устройстве…</div>
      )}
      {secretKeysHere === false && (
        <div className="settings-hint">
          Ключа секретных чатов на этом устройстве нет. Откройте его кодом восстановления в
          секретном чате — после этого код можно будет перевыпустить здесь.
        </div>
      )}
      {secretKeysHere && !rotatedSecretCode && (
        <>
          <div className="settings-hint">
            Ключ восстановления секретных чатов открывает резервную копию их ключей. Если старый
            ключ мог попасть к другим, перевыпустите его: прежний перестанет работать, а ключ и
            переписка останутся прежними.
          </div>
          <button
            type="button"
            className="ghost-btn small"
            disabled={rotatingSecret}
            onClick={() => void rotateSecretCode()}
          >
            {rotatingSecret ? 'Перевыпускаем…' : 'Перевыпустить ключ восстановления'}
          </button>
        </>
      )}
      {secretCodeError && <div className="ms-secret-error">{secretCodeError}</div>}
      {rotatedSecretCode && (
        <>
          <div className="settings-hint">
            Новый ключ показан один раз и уже заменил прежний. Сохраните его — на сервере ключа нет.
          </div>
          <code className="auth-recovery-code">{rotatedSecretCode}</code>
          <div className="auth-recovery-actions">
            <button type="button" className="primary" onClick={downloadSecretCode}>
              Сохранить файл
            </button>
            <button
              type="button"
              className="auth-guest-btn"
              onClick={async () => {
                await copyText(rotatedSecretCode)
                setSecretCodeCopied(true)
              }}
            >
              {secretCodeCopied ? 'Скопировано' : 'Скопировать код'}
            </button>
          </div>
        </>
      )}

      <label className="settings-label">О приложении</label>
      <div className="settings-hint">
        {/* Абсолютный адрес: в Electron/Android относительный /privacy.html вёл бы
            в никуда. Путь зависит от языка: статическая страница живёт вне React */}
        <a
          href={`${appOrigin()}${privacyPolicyPath(language)}`}
          target="_blank"
          rel="noreferrer"
          style={{ color: 'var(--brand)', fontWeight: 600 }}
        >
          Политика конфиденциальности
        </a>
      </div>
    </div>
  )
}
