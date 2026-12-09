import { useEffect, useRef, useState } from 'react'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { useAppCtx } from '../app/AppContext'
import { api, ApiError } from '../lib/net/api'
import { issueRecoveryFromEscrow, readSealedRecoveryCode, rewrapEscrowedKey } from '../lib/crypto/e2ee'
import { escrowStoreAvailable, forgetEscrowKey, loadEscrowKey, saveEscrowKey } from '../lib/crypto/escrowStore'
import type { AdminUser } from './AdminUsersPanel'
import type { AuditItem } from './AdminAuditPanel'
import { formatAgo } from '../lib/format'

// Шаги окна: сначала выбор по ситуации, затем один из двух сценариев.
type AccessStep = 'choose' | 'reset' | 'code'

function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%_-'
  const random = crypto.getRandomValues(new Uint32Array(16))
  return Array.from(random, (value) => alphabet[value % alphabet.length]).join('')
}

// Модалка восстановления доступа: сброс пароля с возвратом переписки или выдача
// самостоятельного кода, в том числе для архивных пар ключей. Вынесена из AdminPage
// целиком; родитель только открывает её для выбранного пользователя и принимает
// последствия сброса (метка mustChangePassword и записи журнала) колбэками.
export default function AdminAccessRecoveryModal({
  target,
  onClose,
  onUserReset,
  onAuditEntry
}: {
  target: AdminUser
  onClose: () => void
  onUserReset: (userId: string) => void
  onAuditEntry: (entry: AuditItem) => void
}) {
  const { token } = useAppCtx()

  const [accessStep, setAccessStep] = useState<AccessStep>('choose')
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetDone, setResetDone] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetCopied, setResetCopied] = useState(false)
  const [resetMediaPending, setResetMediaPending] = useState(false)
  // Закрытая половина ключа восстановления. Живёт ТОЛЬКО в этом состоянии, на сервер
  // не уходит и в localStorage не сохраняется — администратор вставляет её на время сброса.
  const [escrowKey, setEscrowKey] = useState('')
  const [keyRestore, setKeyRestore] = useState<'none' | 'done' | 'skipped' | 'failed'>('none')
  const [keyRestoreError, setKeyRestoreError] = useState('')
  // Ключ можно запомнить только там, где оболочка шифрует хранимое средствами ОС
  // (Electron/Tauri). В вебе такого моста нет — тогда ключ живёт до перезагрузки вкладки.
  const [escrowCanStore, setEscrowCanStore] = useState(false)
  const [escrowRemember, setEscrowRemember] = useState(false)
  const [escrowStored, setEscrowStored] = useState(false)
  const [escrowFileName, setEscrowFileName] = useState('')
  const [escrowError, setEscrowError] = useState('')
  // Сервер отказывает в сбросе, если у человека нет ни одной копии ключа. Обходить
  // этот отказ можно, но только руками и осознанно — галочка появляется после отказа.
  const [resetBlocked, setResetBlocked] = useState(false)
  const [confirmHistoryLoss, setConfirmHistoryLoss] = useState(false)
  const escrowFileInput = useRef<HTMLInputElement>(null)
  const recoverFileInput = useRef<HTMLInputElement>(null)

  // Выдача кода восстановления — шаг того же окна, но действие принципиально другое:
  // эскроу-копия открывается ключом администратора когда угодно, а результат — само-
  // стоятельный код, который человек введёт сам. Пароль пользователя знать не нужно,
  // окно «пока стоит mustChangePassword» не действует, попыток сколько угодно.
  const [recoverBusy, setRecoverBusy] = useState(false)
  const [recoverError, setRecoverError] = useState('')
  const [recoverBackup, setRecoverBackup] = useState<Awaited<
    ReturnType<typeof api.adminKeyBackup>
  > | null>(null)
  const [issuedCode, setIssuedCode] = useState('')
  const [issuedCopied, setIssuedCopied] = useState(false)
  const [issuedForRetired, setIssuedForRetired] = useState(false)
  // Код, выпущенный заранее и просто прочитанный ключом администратора. Показывается
  // рядом с формой: он уже работает, но не должен закрывать собой выдачу кодов
  // для архивных пар.
  const [presetCode, setPresetCode] = useState('')

  // Сброс состояния и загрузка состояния ключей при открытии окна: без неё выбор
  // сценария делался бы вслепую — например, код предлагался бы там, где выдавать его не из чего.
  useEffect(() => {
    setAccessStep('choose')
    setTemporaryPassword(generateTemporaryPassword())
    setResetDone(false)
    setResetError('')
    setEscrowError('')
    setResetCopied(false)
    setResetMediaPending(false)
    setResetBlocked(false)
    setConfirmHistoryLoss(false)
    setRecoverBusy(false)
    setRecoverError('')
    setRecoverBackup(null)
    setIssuedCode('')
    setIssuedCopied(false)
    setIssuedForRetired(false)
    setPresetCode('')
    setKeyRestore('none')
    setKeyRestoreError('')
    let cancelled = false
    api.adminKeyBackup(target.id, token)
      .then((b) => { if (!cancelled) setRecoverBackup(b) })
      .catch((e) => {
        // Не блокируем сброс: он не зависит от этих данных, они лишь уточняют выбор.
        if (!cancelled) setRecoverError(e instanceof Error ? e.message : 'Не удалось получить состояние ключей')
      })
    return () => { cancelled = true }
  }, [target, token])

  // Ключ подставляется сам, если он сохранён на этом устройстве: администратор
  // выбирает файл один раз, а не на каждый сброс.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const canStore = await escrowStoreAvailable()
      if (cancelled) return
      setEscrowCanStore(canStore)
      const saved = await loadEscrowKey()
      if (cancelled || !saved) return
      setEscrowKey(saved)
      setEscrowStored(true)
      setEscrowRemember(true)
      setEscrowFileName('сохранён на этом устройстве')
    })()
    return () => { cancelled = true }
  }, [target])

  async function pickEscrowFile(file: File | null) {
    if (!file) return
    const text = (await file.text()).trim()
    if (!text || !/^[A-Za-z0-9+/=s]+$/.test(text)) {
      setEscrowError('Это не похоже на файл ключа восстановления')
      return
    }
    setEscrowError('')
    setEscrowKey(text)
    setEscrowFileName(file.name)
  }

  // Запоминаем ключ на устройстве только после успешной операции: до неё неизвестно,
  // тот ли это файл, а сохранять заведомо негодный ключ — вредная услуга.
  async function rememberEscrowKeyIfAsked() {
    if (!escrowRemember || escrowStored) return
    const saved = await saveEscrowKey(escrowKey.trim())
    setEscrowStored(saved)
    if (saved) setEscrowFileName('сохранён на этом устройстве')
  }

  // Заранее выпущенный код распечатывается сразу, как только есть и копия, и файл
  // ключа: выдавать новый в этом случае незачем — рабочий уже существует.
  //
  // Отдельно от issuedCode (кода, выданного только что): готовый код показывается
  // ВМЕСТЕ с формой, а не вместо неё. Иначе он перекрывал бы экран выдачи целиком,
  // и до кодов для архивных пар — единственного пути к переписке под прежним ключом —
  // нельзя было бы добраться вообще.
  useEffect(() => {
    const sealed = recoverBackup?.adminRecoveryCodeSealed
    if (!sealed || !escrowKey.trim() || issuedCode || presetCode) return
    let cancelled = false
    readSealedRecoveryCode(escrowKey.trim(), sealed)
      .then((code) => {
        if (!cancelled) setPresetCode(code)
      })
      .catch((e) => {
        if (!cancelled) setEscrowError(e instanceof Error ? e.message : 'Не удалось прочитать код')
      })
    return () => { cancelled = true }
  }, [recoverBackup, escrowKey, issuedCode, presetCode])

  // Назад к выбору сценария: пока ничего не сделано, вернуться должно быть можно —
  // администратор нередко понимает, что нужен другой путь, уже открыв первый.
  function backToChoice() {
    if (resetBusy || recoverBusy || resetDone || issuedCode) return
    setAccessStep('choose')
    setResetError('')
    setRecoverError('')
    setEscrowError('')
  }

  // retiredKeyId — код для АРХИВНОЙ пары: открывает переписку, зашифрованную до
  // очередной смены ключа. Без него код выдаётся для текущей пары.
  async function doIssueRecovery(retiredKeyId?: string) {
    if (recoverBusy) return
    const sealed = retiredKeyId
      ? recoverBackup?.retired.find((entry) => entry.id === retiredKeyId)?.escrowEncPrivKey
      : recoverBackup?.escrowEncPrivKey
    if (!sealed) return
    if (!escrowKey.trim()) {
      setEscrowError('Выберите файл ключа восстановления')
      return
    }
    setRecoverBusy(true)
    setRecoverError('')
    try {
      // Распечатывание и перешифровка идут ЗДЕСЬ, в браузере: закрытая половина
      // эскроу-ключа на сервер не уходит — туда попадает только готовая обёртка.
      const issued = await issueRecoveryFromEscrow(escrowKey.trim(), sealed)
      const result = await api.adminIssueRecovery(
        target.id,
        issued.recoveryEncPrivKey,
        issued.adminRecoveryCodeSealed,
        token,
        retiredKeyId,
        issued.recoveryVerifier
      )
      if (result.audit) onAuditEntry(result.audit)
      setIssuedCode(issued.code)
      setIssuedForRetired(!!retiredKeyId)
      await rememberEscrowKeyIfAsked()
    } catch (e) {
      setRecoverError(e instanceof Error ? e.message : 'Не удалось выдать код восстановления')
    } finally {
      setRecoverBusy(false)
    }
  }

  async function dropStoredEscrowKey() {
    await forgetEscrowKey()
    setEscrowKey('')
    setEscrowStored(false)
    setEscrowRemember(false)
    setEscrowFileName('')
  }

  function closeAccessRecovery() {
    if (resetBusy || recoverBusy) return
    onClose()
    setAccessStep('choose')
    setRecoverBackup(null)
    setRecoverError('')
    setIssuedCode('')
    setIssuedCopied(false)
    setIssuedForRetired(false)
    setPresetCode('')
    setTemporaryPassword('')
    setResetDone(false)
    setResetError('')
    setEscrowError('')
    setResetCopied(false)
    setResetMediaPending(false)
    setResetBlocked(false)
    setConfirmHistoryLoss(false)
    // Ключ не оставляем в памяти дольше одного сброса — кроме случая, когда он
    // сохранён на устройстве: там он и так лежит под шифрованием ОС.
    if (!escrowStored) {
      setEscrowKey('')
      setEscrowFileName('')
    }
    setKeyRestore('none')
    setKeyRestoreError('')
  }

  async function doResetPassword() {
    if (resetBusy || resetDone) return
    if (temporaryPassword.length < 10) {
      setResetError('Временный пароль — минимум 10 символов')
      return
    }
    if (new TextEncoder().encode(temporaryPassword).length > 72) {
      setResetError('Временный пароль слишком длинный (максимум 72 байта)')
      return
    }

    setResetBusy(true)
    setResetError('')
    try {
      const result = await api.adminResetPassword(
        target.id,
        temporaryPassword,
        token,
        confirmHistoryLoss
      )
      onUserReset(target.id)
      if (result.audit) onAuditEntry(result.audit)
      setResetMediaPending(!!result.mediaRevocationPending)
      setResetDone(true)

      // Возврат прежней переписки. Расшифровка идёт ЗДЕСЬ, в браузере администратора:
      // закрытая половина ключа на сервер не отправляется. Сбой на этом шаге не
      // отменяет сам сброс — пароль уже выдан, человек войдёт в аккаунт в любом случае.
      if (!result.escrowEncPrivKey) {
        setKeyRestore('skipped')
        setKeyRestoreError('У пользователя нет резервной копии ключа — прежняя переписка откроется только на его прежнем устройстве или по коду восстановления.')
      } else if (!escrowKey.trim()) {
        setKeyRestore('skipped')
        setKeyRestoreError('Ключ восстановления не введён — прежняя переписка останется недоступной на новых устройствах.')
      } else {
        try {
          const rewrapped = await rewrapEscrowedKey(escrowKey.trim(), result.escrowEncPrivKey, temporaryPassword)
          // Токен привязывает возврат ключа к этому сбросу: если пароль успели сбросить
          // заново, сервер откажет, и мы не запрём ключ под уже недействительным паролем.
          const restore = await api.adminRestoreKey(target.id, rewrapped, token, result.keyRestoreToken)
          if (restore.audit) onAuditEntry(restore.audit)
          setKeyRestore('done')
          await rememberEscrowKeyIfAsked()
        } catch (keyFailure) {
          setKeyRestore('failed')
          setKeyRestoreError(keyFailure instanceof Error ? keyFailure.message : 'Не удалось восстановить ключ переписки')
        }
      }
    } catch (resetFailure) {
      // Сервер отказал: копий ключа нет вообще. Это не ошибка ввода, а предложение
      // сделать по-другому — поэтому показываем не только текст, но и выход из ситуации.
      if (resetFailure instanceof ApiError && resetFailure.data?.code === 'no_key_backup') {
        setResetBlocked(true)
      }
      setResetError(resetFailure instanceof Error ? resetFailure.message : 'Не удалось сбросить пароль')
    } finally {
      setResetBusy(false)
    }
  }

  async function copyTemporaryPassword() {
    try {
      await navigator.clipboard.writeText(temporaryPassword)
      setResetCopied(true)
      window.setTimeout(() => setResetCopied(false), 1800)
    } catch {
      setResetError('Не удалось скопировать. Выделите пароль и скопируйте вручную.')
    }
  }

  return (
        <Modal
          title={`Восстановление доступа · ${target.displayName || target.username}`}
          onClose={closeAccessRecovery}
          width={470}
        >
          <div className="adm-resetform">
            {/* Шаг выбора. Сценария всего два, но разница между ними неочевидна, поэтому
                каждый подписан тем, когда он нужен, а состояние ключей показано рядом —
                иначе выбирать пришлось бы вслепую. */}
            {accessStep === 'choose' && (
              <>
                <p className="adm-reset-lead">
                  Чаще всего нужен первый пункт: сброс пароля сам возвращает и переписку, если
                  ключ восстановления у вас под рукой.
                </p>
                <div className="adm-reset-hint">
                  {!recoverBackup
                    ? 'Проверяем состояние ключей…'
                    : [
                        `копия ключа переписки: ${recoverBackup.escrowEncPrivKey ? 'есть' : 'нет'}`,
                        `свой код у пользователя: ${recoverBackup.hasOwnRecoveryCode ? 'есть' : 'нет'}`,
                        ...(recoverBackup.retired.length
                          ? [`архивных пар ключей: ${recoverBackup.retired.length}`]
                          : [])
                      ].join(' · ')}
                </div>

                <button className="adm-access-choice" type="button" onClick={() => setAccessStep('reset')}>
                  <b>Сбросить пароль и вернуть переписку</b>
                  <span>
                    Человек забыл пароль. Выдадите временный — и прежняя переписка вернётся сама,
                    на любом устройстве. Все его сессии и звонки при этом завершатся.
                  </span>
                </button>

                <button
                  className="adm-access-choice"
                  type="button"
                  onClick={() => setAccessStep('code')}
                  disabled={!recoverBackup?.escrowEncPrivKey && !recoverBackup?.retired.length}
                >
                  <b>Выдать код восстановления</b>
                  <span>
                    Пароль менять не нужно, окно после сброса уже закрыто — или надо открыть
                    переписку под прежними ключами, до которой сброс не дотягивается.
                  </span>
                </button>

                {recoverBackup && !recoverBackup.escrowEncPrivKey && (
                  <div className="adm-reset-warning">
                    Резервной копии ключа нет — вернуть переписку нечем, сброс оставит её закрытой.
                    Копия появляется сама при первом входе в свежую версию приложения: если человек
                    ещё может войти, попросите его сделать это до сброса.
                  </div>
                )}
                {recoverError && <div className="adm-reset-error" role="alert">{recoverError}</div>}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={closeAccessRecovery}>Закрыть</button>
                </div>
              </>
            )}

            {accessStep === 'reset' && (!resetDone ? (
              <>
                <p className="adm-reset-lead">
                  Введите или сгенерируйте временный пароль. Пользователь войдёт по нему один раз и сразу
                  увидит обязательное окно установки собственного пароля.
                </p>
                <label className="adm-label">Временный пароль</label>
                <div className="adm-reset-password-row">
                  <input
                    className="set-input adm-reset-password"
                    type="text"
                    value={temporaryPassword}
                    onChange={(event) => setTemporaryPassword(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={resetBusy}
                    maxLength={72}
                  />
                  <button
                    className="ghost-btn"
                    type="button"
                    onClick={() => setTemporaryPassword(generateTemporaryPassword())}
                    disabled={resetBusy}
                  >
                    Новый
                  </button>
                </div>
                <label className="adm-label">Ключ восстановления администратора</label>
                <input
                  ref={escrowFileInput}
                  type="file"
                  hidden
                  onChange={(event) => {
                    void pickEscrowFile(event.target.files?.[0] ?? null)
                    event.target.value = ''
                  }}
                />
                <div className="adm-escrow-row">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => escrowFileInput.current?.click()}
                    disabled={resetBusy}
                  >
                    {escrowKey ? 'Выбрать другой файл' : 'Выбрать файл ключа'}
                  </button>
                  {escrowKey ? (
                    <span className="adm-escrow-state ok">
                      <Icon name="lock" size={14} /> {escrowFileName || 'ключ вставлен'}
                    </span>
                  ) : (
                    <span className="adm-escrow-state">файл не выбран</span>
                  )}
                  {escrowStored && (
                    <button type="button" className="ghost-btn" onClick={dropStoredEscrowKey} disabled={resetBusy}>
                      Забыть ключ
                    </button>
                  )}
                </div>
                {!escrowStored && escrowCanStore && escrowKey && (
                  <label className="adm-escrow-remember">
                    <input
                      type="checkbox"
                      checked={escrowRemember}
                      onChange={(event) => setEscrowRemember(event.target.checked)}
                      disabled={resetBusy}
                    />
                    <span>Запомнить на этом устройстве — больше выбирать файл не придётся</span>
                  </label>
                )}
                <textarea
                  className="set-input adm-escrow-key"
                  value={escrowKey}
                  onChange={(event) => { setEscrowKey(event.target.value); setEscrowFileName('') }}
                  placeholder="…или вставьте содержимое файла escrow.key сюда"
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={resetBusy}
                />
                <div className="adm-reset-hint">
                  Ключ расшифровывается здесь, в вашем браузере, и на сервер не отправляется.
                  {escrowCanStore
                    ? ' Сохранённый ключ шифруется средствами системы — как ключ вашей переписки.'
                    : ' В браузере сохранить его нельзя: нет системного шифрования, поэтому файл выбирается заново на каждый сброс.'}
                </div>
                <div className="adm-reset-warning">
                  Сброс завершит все активные сессии и звонки пользователя. С ключом восстановления
                  прежняя переписка откроется у пользователя на любом устройстве. Без него — только
                  на том, где он уже пользовался приложением, или по его коду восстановления.
                </div>
                {(escrowError || resetError) && (
                  <div className="adm-reset-error" role="alert">{escrowError || resetError}</div>
                )}
                {resetBlocked && (
                  // Отказ сервера: копий ключа нет ни одной. Правильный выход — не
                  // обходить запрет, а попросить человека зайти в приложение, поэтому
                  // рекомендация идёт первой, а галочка обхода — последней.
                  <div className="adm-reset-warning">
                    <b>Что делать вместо сброса</b>
                    <p>
                      Попросите человека просто открыть приложение и войти под своим паролем —
                      копия ключа создастся автоматически при первом же входе. После этого сброс
                      станет безопасным, и переписка переживёт его целиком.
                    </p>
                    <p>
                      Если войти он уже не может и переписку всё равно не спасти — сброс можно
                      выполнить принудительно.
                    </p>
                    <label className="adm-escrow-remember">
                      <input
                        type="checkbox"
                        checked={confirmHistoryLoss}
                        onChange={(event) => setConfirmHistoryLoss(event.target.checked)}
                        disabled={resetBusy}
                      />
                      <span>Сбросить всё равно — понимаю, что личная переписка будет потеряна</span>
                    </label>
                  </div>
                )}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={backToChoice} disabled={resetBusy}>
                    Назад
                  </button>
                  <button className="primary" onClick={doResetPassword} disabled={resetBusy || !temporaryPassword}>
                    {resetBusy ? 'Сбрасываем…' : 'Установить временный пароль'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="adm-reset-success">
                  <b>Пароль установлен</b>
                  <span>Передайте его пользователю безопасным способом. После закрытия окно его не сохранит.</span>
                </div>
                <label className="adm-label">Временный пароль</label>
                <div className="adm-reset-password-row">
                  <input
                    className="set-input adm-reset-password"
                    type="text"
                    value={temporaryPassword}
                    readOnly
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button className="primary" type="button" onClick={copyTemporaryPassword}>
                    {resetCopied ? 'Скопировано ✓' : 'Копировать'}
                  </button>
                </div>
                {keyRestore === 'done' && (
                  <div className="adm-reset-success">
                    <b>Переписка восстановлена</b>
                    <span>
                      Прежний ключ возвращён и закрыт этим временным паролём — пользователь откроет всю
                      историю с любого устройства, ничего не помня.
                    </span>
                  </div>
                )}
                {(keyRestore === 'skipped' || keyRestore === 'failed') && (
                  <div className="adm-reset-warning">
                    {keyRestore === 'failed' ? 'Ключ переписки восстановить не удалось: ' : ''}
                    {keyRestoreError}
                  </div>
                )}
                {resetMediaPending && (
                  <div className="adm-reset-warning">
                    Старые токены уже отозваны, но TarnMedia временно не подтвердил завершение активного звонка.
                  </div>
                )}
                {resetError && <div className="adm-reset-error" role="alert">{resetError}</div>}
                <div className="adm-banform-actions">
                  <button className="primary" onClick={closeAccessRecovery}>Готово</button>
                </div>
              </>
            ))}

            {accessStep === 'code' && (issuedCode ? (
              <>
                <div className="adm-reset-success">
                  {/* Здесь всегда именно ВЫДАННЫЙ сейчас код: заранее выпущенный
                      показывается отдельным блоком на форме и сюда не попадает. */}
                  <b>Код восстановления выдан</b>
                  <span>
                    {issuedForRetired
                      ? 'Передайте его пользователю. Он вводит код в настройках, в разделе «Переписка под прежним ключом», — и сообщения, зашифрованные до смены ключа, открываются. Сброс пароля для этого не нужен.'
                      : 'Передайте его пользователю. Он вводит код в настройках, в разделе «Доступ к личной переписке», — или на экране установки нового пароля, если пароль тоже сбрасывался. Прежний код при этом перестаёт работать.'}
                  </span>
                </div>
                <div className="adm-issued-code">
                  <code>{issuedCode}</code>
                  <button
                    className="primary"
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(issuedCode)
                        setIssuedCopied(true)
                        window.setTimeout(() => setIssuedCopied(false), 1800)
                      } catch {
                        setRecoverError('Не удалось скопировать. Выделите код и скопируйте вручную.')
                      }
                    }}
                  >
                    {issuedCopied ? 'Скопировано ✓' : 'Копировать'}
                  </button>
                </div>
                <div className="adm-reset-warning">
                  {issuedForRetired ? (
                    <>
                      Код для архивной пары открывает только прежнюю переписку. Пароль им не меняется:
                      в аккаунт человек должен войти сам, а код введёт в настройках.
                    </>
                  ) : (
                    <>
                      Этим кодом человек и войдёт, и вернёт переписку — на экране входа, по ссылке
                      «Забыли пароль?». Сбрасывать пароль отдельно не нужно; все прежние сеансы при
                      этом завершатся.
                    </>
                  )}
                </div>
                {recoverError && <div className="adm-reset-error" role="alert">{recoverError}</div>}
                <div className="adm-banform-actions">
                  <button className="primary" onClick={closeAccessRecovery}>Готово</button>
                </div>
              </>
            ) : (
              <>
                <p className="adm-reset-lead">
                  Ваш ключ восстановления открывает резервную копию ключа переписки этого пользователя
                  и превращает её в одноразовый код. Код можно выдать когда угодно и сколько угодно раз —
                  сброс пароля для этого не нужен.
                </p>
                {recoverBackup && !recoverBackup.escrowEncPrivKey && (
                  <div className="adm-reset-warning">
                    У пользователя нет резервной копии ключа — восстановить переписку нечем. Копия
                    появляется при первом входе в свежую версию приложения.
                  </div>
                )}
                {recoverBackup?.adminRecoveryIssuedAt && (
                  <div className="adm-reset-hint">
                    Код уже выдавался {formatAgo(recoverBackup.adminRecoveryIssuedAt)}. Новый код заменит прежний.
                  </div>
                )}
                {/* Готовый код, выпущенный заранее: выдавать новый незачем, он уже работает. */}
                {presetCode && (
                  <>
                    <div className="adm-reset-success">
                      <b>Готовый код восстановления</b>
                      <span>
                        Выпущен заранее и уже работает — передайте его пользователю. Выдавать новый
                        нужно, только если этот утёк или потерян.
                      </span>
                    </div>
                    <div className="adm-issued-code">
                      <code>{presetCode}</code>
                      <button
                        className="primary"
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(presetCode)
                            setIssuedCopied(true)
                            window.setTimeout(() => setIssuedCopied(false), 1800)
                          } catch {
                            setRecoverError('Не удалось скопировать. Выделите код и скопируйте вручную.')
                          }
                        }}
                      >
                        {issuedCopied ? 'Скопировано ✓' : 'Копировать'}
                      </button>
                    </div>
                  </>
                )}
                <label className="adm-label">Ключ восстановления администратора</label>
                <input
                  ref={recoverFileInput}
                  type="file"
                  hidden
                  onChange={(event) => {
                    void pickEscrowFile(event.target.files?.[0] ?? null)
                    event.target.value = ''
                  }}
                />
                <div className="adm-escrow-row">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => recoverFileInput.current?.click()}
                    disabled={recoverBusy}
                  >
                    {escrowKey ? 'Выбрать другой файл' : 'Выбрать файл ключа'}
                  </button>
                  {escrowKey ? (
                    <span className="adm-escrow-state ok">
                      <Icon name="lock" size={14} /> {escrowFileName || 'ключ вставлен'}
                    </span>
                  ) : (
                    <span className="adm-escrow-state">файл не выбран</span>
                  )}
                  {escrowStored && (
                    <button type="button" className="ghost-btn" onClick={dropStoredEscrowKey} disabled={recoverBusy}>
                      Забыть ключ
                    </button>
                  )}
                </div>
                {!escrowStored && escrowCanStore && escrowKey && (
                  <label className="adm-escrow-remember">
                    <input
                      type="checkbox"
                      checked={escrowRemember}
                      onChange={(event) => setEscrowRemember(event.target.checked)}
                      disabled={recoverBusy}
                    />
                    <span>Запомнить на этом устройстве — больше выбирать файл не придётся</span>
                  </label>
                )}
                {/* Тот же способ ввода, что и на шаге сброса: окно одно, и ключ в нём
                    должен приниматься одинаково, где бы он ни понадобился. */}
                <textarea
                  className="set-input adm-escrow-key"
                  value={escrowKey}
                  onChange={(event) => { setEscrowKey(event.target.value); setEscrowFileName('') }}
                  placeholder="…или вставьте содержимое файла escrow.key сюда"
                  rows={2}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={recoverBusy}
                />
                <div className="adm-reset-hint">
                  Копия расшифровывается здесь, в вашем браузере: закрытая половина ключа на сервер
                  не отправляется — туда уходит только обёртка, закрытая выданным кодом.
                </div>
                {recoverBackup?.hasOwnRecoveryCode && (
                  <div className="adm-reset-hint">
                    У пользователя есть и собственный код восстановления — он продолжит работать,
                    выданный код его не отменяет.
                  </div>
                )}

                {/* Архивные пары: переписка, зашифрованная до очередной смены ключа.
                    Код для них — отдельный, потому что и ключи там другие. */}
                {!!recoverBackup?.retired.length && (
                  <>
                    <label className="adm-label">Переписка под прежними ключами</label>
                    <div className="adm-reset-hint">
                      Ключ у этого человека менялся. Сообщения, зашифрованные до смены, откроются
                      отдельным кодом — он вводит его в настройках, в разделе «Переписка под
                      прежним ключом».
                    </div>
                    {recoverBackup.retired.map((entry) => (
                      <div className="adm-escrow-row" key={entry.id}>
                        <span className="adm-escrow-state">
                          сменён {formatAgo(entry.retiredAt)}
                          {entry.alreadyIssued ? ' · код уже выдавался' : ''}
                        </span>
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() => doIssueRecovery(entry.id)}
                          disabled={recoverBusy || !escrowKey.trim()}
                        >
                          Выдать код для этой пары
                        </button>
                      </div>
                    ))}
                  </>
                )}
                {(escrowError || recoverError) && (
                  <div className="adm-reset-error" role="alert">{escrowError || recoverError}</div>
                )}
                <div className="adm-banform-actions">
                  <button className="ghost-btn" onClick={backToChoice} disabled={recoverBusy}>
                    Назад
                  </button>
                  <button
                    className="primary"
                    onClick={() => doIssueRecovery()}
                    disabled={recoverBusy || !recoverBackup?.escrowEncPrivKey || !escrowKey.trim()}
                  >
                    {recoverBusy ? 'Выдаём…' : 'Выдать код восстановления'}
                  </button>
                </div>
              </>
            ))}
          </div>
        </Modal>
  )
}
