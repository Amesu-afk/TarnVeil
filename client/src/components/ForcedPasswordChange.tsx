import { useEffect, useState, type FormEvent } from 'react'
import type { AppUser } from '../app/AppContext'
import logoUrl from '../assets/logo-ghost.svg'
import { Icon } from './ui/Icon'
import { api, setMediaToken } from '../lib/api'
import { activate as e2eeActivate, prepareRewrapForNewPassword, recoverWithCode } from '../lib/e2ee'
import './forced-password-change.css'

interface Props {
  token: string
  user: AppUser
  onLogout: () => void
  onUserUpdate: (user: AppUser) => void
  onTokenUpdate: (token: string) => void
}

export function forcedPasswordFormError(
  temporaryPassword: string,
  newPassword: string,
  confirmation: string
): string | null {
  if (!temporaryPassword || !newPassword || !confirmation) return 'Заполните все поля'
  if (newPassword.length < 6) return 'Новый пароль — минимум 6 символов'
  if (new TextEncoder().encode(newPassword).length > 72) {
    return 'Новый пароль слишком длинный (максимум 72 байта)'
  }
  if (newPassword === temporaryPassword) return 'Новый пароль должен отличаться от временного'
  if (newPassword !== confirmation) return 'Новые пароли не совпадают'
  return null
}

export default function ForcedPasswordChange({
  token,
  user,
  onLogout,
  onUserUpdate,
  onTokenUpdate,
}: Props) {
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [codeOpen, setCodeOpen] = useState(false)
  const [showPasswords, setShowPasswords] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // При восстановлении после перезапуска приложение ещё не монтировало общий слой
  // данных. Поднимаем E2EE-ключ с этого устройства здесь, чтобы одним запросом
  // перешифровать его новым паролем вместе со сменой passwordHash.
  useEffect(() => {
    e2eeActivate(token, user.id)
  }, [token, user.id])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const localError = forcedPasswordFormError(temporaryPassword, newPassword, confirmation)
    if (localError) {
      setError(localError)
      return
    }

    setBusy(true)
    setError('')
    try {
      // Код вводят ДО перешифровки: он поднимает прежний приватный ключ, и дальше
      // обычная ветка видит его как локальный — пара не меняется, история цела.
      if (recoveryCode.trim()) await recoverWithCode(recoveryCode)
      // Единственное место с allowNewKeyPair: если на этом устройстве нет подходящего
      // ключа, создать новую пару — единственный способ вообще завершить восстановление.
      // Что при этом теряется, сказано в предупреждении под формой.
      const rewrap = await prepareRewrapForNewPassword(newPassword, { allowNewKeyPair: true })
      const result = await api.changePassword(temporaryPassword, newPassword, token, rewrap.encPrivKey, rewrap.pubKey, rewrap.escrowEncPrivKey)
      if (result.mediaToken) setMediaToken(result.mediaToken)
      if (result.token) onTokenUpdate(result.token)
      onUserUpdate(result.user ?? { ...user, mustChangePassword: false })
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Не удалось установить новый пароль')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="forced-password-page">
      <section className="forced-password-card" role="dialog" aria-modal="true" aria-labelledby="forced-password-title">
        <div className="forced-password-brand">
          <img src={logoUrl} alt="" width={58} height={58} />
          <span>TarnVeil</span>
        </div>
        <div className="forced-password-lock" aria-hidden="true"><Icon name="lock" size={25} /></div>
        <p className="forced-password-eyebrow">Восстановление доступа</p>
        <h1 id="forced-password-title">Установите свой новый пароль</h1>
        <p className="forced-password-lead">
          Вы вошли по временному паролю администратора. До его замены чаты, звонки и настройки недоступны.
        </p>

        <form className="forced-password-form" onSubmit={submit}>
          <label>
            <span>Временный пароль</span>
            <input
              type={showPasswords ? 'text' : 'password'}
              value={temporaryPassword}
              onChange={(event) => setTemporaryPassword(event.target.value)}
              autoComplete="current-password"
              autoFocus
              disabled={busy}
            />
          </label>
          <label>
            <span>Новый пароль</span>
            <input
              type={showPasswords ? 'text' : 'password'}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              disabled={busy}
            />
          </label>
          <label>
            <span>Повторите новый пароль</span>
            <input
              type={showPasswords ? 'text' : 'password'}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="new-password"
              disabled={busy}
            />
          </label>

          {/* Код восстановления — единственный способ вернуть прежнюю переписку на
              устройстве, где приложением ещё не пользовались. Прячем под ссылку:
              у большинства восстановление идёт на своём устройстве и код не нужен. */}
          {codeOpen ? (
            <label>
              <span>Код восстановления</span>
              <input
                type="text"
                value={recoveryCode}
                onChange={(event) => setRecoveryCode(event.target.value)}
                placeholder="например, k7mfp-2xqva-9hbnr-3ewzt-8cdju"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </label>
          ) : (
            <button type="button" className="forced-password-linkbtn" onClick={() => setCodeOpen(true)} disabled={busy}>
              У меня есть код восстановления
            </button>
          )}

          <label className="forced-password-show">
            <input
              type="checkbox"
              checked={showPasswords}
              onChange={(event) => setShowPasswords(event.target.checked)}
              disabled={busy}
            />
            <span>Показать пароли</span>
          </label>

          {error && <div className="forced-password-error" role="alert">{error}</div>}

          <div className="forced-password-warning">
            На прежнем устройстве ключ личной переписки будет сохранён, и старые сообщения останутся
            читаемыми. На новом устройстве историю вернёт код восстановления — либо администратор,
            если он восстановил ключ вместе со сбросом. Без того и другого прежняя переписка
            расшифрована не будет.
          </div>

          <button className="forced-password-submit" type="submit" disabled={busy}>
            {busy ? 'Сохраняем…' : 'Сохранить новый пароль'}
          </button>
          <button className="forced-password-logout" type="button" onClick={onLogout} disabled={busy}>
            Выйти из аккаунта
          </button>
        </form>
      </section>
    </main>
  )
}
