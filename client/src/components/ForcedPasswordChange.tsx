import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AppUser } from '../app/AppContext'
import logoUrl from '../assets/logo-ghost.svg'
import { Icon } from './ui/Icon'
import { api, ApiError, setMediaToken } from '../lib/net/api'
import {
  activate as e2eeActivate,
  configure as e2eeConfigure,
  ensureMasterKey,
  extractRecoveryCode,
  inspectRewrapOutlook,
  prepareRewrapForNewPassword,
  recoverWithCode,
  type RewrapOutlook
} from '../lib/crypto/e2ee'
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
  if (newPassword.length < 10) return 'Новый пароль — минимум 10 символов'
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
  const [outlook, setOutlook] = useState<RewrapOutlook | null>(null)
  const [acceptLoss, setAcceptLoss] = useState(false)
  const outlookPending = useRef<Promise<RewrapOutlook | null> | null>(null)
  const codeFileInput = useRef<HTMLInputElement>(null)

  // Код чаще сохраняют файлом, чем переписывают: принимаем файл и достаём код из него,
  // не заставляя человека выискивать нужную строку среди пояснений.
  async function pickCodeFile(file: File | null) {
    if (!file) return
    const code = extractRecoveryCode(await file.text())
    if (!code) {
      setError('В этом файле нет кода восстановления')
      return
    }
    setError('')
    setRecoveryCode(code)
  }

  // При восстановлении после перезапуска приложение ещё не монтировало общий слой
  // данных. Поднимаем E2EE-ключ с этого устройства здесь, чтобы одним запросом
  // перешифровать его новым паролем вместе со сменой passwordHash.
  useEffect(() => {
    let cancelled = false
    e2eeActivate(token, user.id)
    // Прогноз держим ещё и промисом: человек может нажать «Сохранить» раньше, чем
    // ответит сервер, и тогда гвард обязан дождаться ответа, а не пропустить смену
    // пароля мимо себя — именно в этот зазор и теряется переписка.
    const pending = inspectRewrapOutlook().catch(() => null)
    outlookPending.current = pending
    void pending.then((next) => {
      if (!cancelled && next) setOutlook(next)
    })
    return () => { cancelled = true }
  }, [token, user.id])

  // Ключа на этом устройстве нет, но вернуть переписку ещё можно — кодом, который
  // человек ввёл сам или который выдаст администратор из своей копии. В этой ситуации
  // молча создавать новую пару нельзя: она необратимо обнулит всю прежнюю личку.
  const rescuePossible =
    !!outlook && outlook.hasHistory && !outlook.keepsHistory && (outlook.canUseCode || outlook.hasEscrowBackup)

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
      // Прогноз мог ещё не приехать — дожидаемся, иначе быстрый клик проскочит гвард.
      const current = outlook ?? (await outlookPending.current) ?? null
      if (current && !outlook) setOutlook(current)
      // Ротация случится, только если подходящего ключа на устройстве нет, а на сервере
      // уже есть пара. Согласие имеет смысл посылать ровно в этом случае — обычная
      // перешифровка под новый пароль ничего не теряет и подтверждать в ней нечего.
      const willRotate = !!current && current.hasHistory && !current.keepsHistory
      const rescue = willRotate && !!current && (current.canUseCode || current.hasEscrowBackup)
      if (rescue && !recoveryCode.trim() && !acceptLoss) {
        setError('Введите код восстановления аккаунта или подтвердите, что продолжаете без него')
        return
      }

      // Код вводят ДО перешифровки: он поднимает прежний приватный ключ, и дальше
      // обычная ветка видит его как локальный — пара не меняется, история цела.
      if (recoveryCode.trim()) await recoverWithCode(recoveryCode)
      // Единственное место с allowNewKeyPair: если на этом устройстве нет подходящего
      // ключа, создать новую пару — единственный способ вообще завершить восстановление.
      // Что при этом теряется, сказано в предупреждении под формой.
      const rewrap = await prepareRewrapForNewPassword(newPassword, { allowNewKeyPair: true })
      // Согласие на ротацию: либо человек отметил его галочкой, либо спасать было
      // нечем и подтверждать нечего. Последнее слово всё равно за сервером — он
      // откажет, если увидит, что путь назад ещё есть.
      const result = await api.changePassword(
        temporaryPassword,
        newPassword,
        token,
        rewrap.encPrivKey,
        rewrap.pubKey,
        rewrap.escrowEncPrivKey,
        willRotate && (acceptLoss || !rescue),
        rewrap.umkPassword
      )
      if (result.mediaToken) setMediaToken(result.mediaToken)
      if (result.token) {
        onTokenUpdate(result.token)
        // Смена пароля поднимает sessionVersion, и прежний токен мгновенно становится
        // недействительным. Модулю E2EE новый токен надо отдать СРАЗУ: реакт-состояние
        // доедет позже, а любой запрос со старым токеном получит 401 — и глобальный
        // обработчик 401 выкинет человека из аккаунта прямо посреди восстановления.
        e2eeConfigure(result.token, user.id)
      }
      // Пара могла быть пересоздана — тогда прежний Master Key относился к мёртвому
      // ключу и сервер его удалил. Заводим новый сразу, а не ждём следующего входа.
      // Сбой здесь не должен отменять успех самой смены пароля.
      await ensureMasterKey(newPassword).catch(() => {})
      onUserUpdate(result.user ?? { ...user, mustChangePassword: false })
    } catch (submitError) {
      // Сервер увидел путь назад, которого не знал прогноз (например, администратор
      // выдал код прямо сейчас). Показываем подтверждение по ЕГО данным — они точнее.
      const refusal = submitError instanceof ApiError ? submitError.data : null
      if (refusal?.code === 'key_loss_confirmation_required') {
        setOutlook({
          hasHistory: true,
          keepsHistory: false,
          canUseCode: !!refusal.rescue?.hasRecoveryCode,
          hasEscrowBackup: !!refusal.rescue?.hasEscrowBackup
        })
        setError('Прежнюю переписку ещё можно вернуть — введите код или подтвердите отказ ниже')
        return
      }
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
          {codeOpen || rescuePossible ? (
            <>
              <label>
                <span>Код восстановления аккаунта</span>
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
              <input
                ref={codeFileInput}
                type="file"
                accept=".txt,text/plain"
                hidden
                onChange={(event) => {
                  void pickCodeFile(event.target.files?.[0] ?? null)
                  event.target.value = ''
                }}
              />
              <button
                type="button"
                className="forced-password-linkbtn"
                onClick={() => codeFileInput.current?.click()}
                disabled={busy}
              >
                Загрузить код из файла
              </button>
            </>
          ) : (
            <button type="button" className="forced-password-linkbtn" onClick={() => setCodeOpen(true)} disabled={busy}>
              У меня есть код восстановления аккаунта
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

          {rescuePossible ? (
            // Здесь и только здесь смена пароля создаёт новую пару ключей. Это точка
            // невозврата для всей прежней лички, а пути назад ещё открыты — поэтому
            // не предупреждение мелким шрифтом, а обязательное подтверждение.
            <div className="forced-password-danger">
              <b>Ключа переписки на этом устройстве нет</b>
              <p>
                Если сохранить пароль прямо сейчас, для вас будет создан новый ключ, и вся прежняя
                личная переписка перестанет открываться навсегда.
              </p>
              <p>
                {outlook?.canUseCode
                  ? 'Введите код восстановления аккаунта в поле выше — история вернётся целиком.'
                  : 'Попросите администратора выдать код восстановления аккаунта и введите его в поле выше — история вернётся целиком.'}
              </p>
              <label className="forced-password-accept">
                <input
                  type="checkbox"
                  checked={acceptLoss}
                  onChange={(event) => setAcceptLoss(event.target.checked)}
                  disabled={busy}
                />
                <span>Продолжить без кода, прежнюю переписку не возвращать</span>
              </label>
            </div>
          ) : outlook?.keepsHistory ? (
            <div className="forced-password-warning">
              Ключ личной переписки на этом устройстве найден — вся история останется читаемой,
              а собеседники ничего не заметят: пара ключей не меняется.
            </div>
          ) : (
            <div className="forced-password-warning">
              На прежнем устройстве ключ личной переписки будет сохранён, и старые сообщения останутся
              читаемыми. На новом устройстве историю вернёт код восстановления аккаунта — либо администратор,
              если он восстановил ключ вместе со сбросом. Без того и другого прежняя переписка
              расшифрована не будет.
            </div>
          )}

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
