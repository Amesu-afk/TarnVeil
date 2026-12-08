import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, setMediaToken, appOrigin, IS_DESKTOP } from '../lib/net/api'
import {
  ANDROID_APK_DOWNLOAD_URL,
  WINDOWS_SETUP_DOWNLOAD_URL,
  WINDOWS_SETUP_MIRROR_URL,
} from '../lib/updateSource'
import logoUrl from '../assets/logo-ghost.svg'
import {
  bootstrapWithPassword,
  configure as e2eeConfigure,
  createRecoveryCode,
  deriveRecoveryVerifier,
  ensureMasterKey,
  extractRecoveryCode,
  recoverWithCode,
  recoveryCodeFileContents,
  rewrapForNewPassword,
} from '../lib/crypto/e2ee'
import { loginFormError, recoverFormError, registerFormError } from './loginForm'
import { markRecoveryCodeSaved, markRecoveryCodeShown } from '../lib/crypto/recoveryCodeSaved'
import { Capacitor } from '@capacitor/core'
import { finishMarketingConversion, reachMarketingGoal, stopMetrika } from '../lib/metrics'
import LanguageSwitcher from '../i18n/LanguageSwitcher'
import { privacyPolicyPath, useLanguage } from '../i18n/LanguageProvider'
import QrLogin from './QrLogin'
import './loginMarketing.css'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

interface User {
  id: string
  username: string
  displayName?: string | null
  isAdmin?: boolean
  isGuest?: boolean
  mustChangePassword?: boolean
}

interface Props {
  onAuth: (token: string, user: User) => void
}

// Карточки возможностей ведут на статические страницы: из приложения в них больше
// нет входа — маркетинговый блок исчезает вместе с экраном входа. Адрес абсолютный
// (см. ссылку на политику ниже): на Android страница открыта не с прод-домена.
const AUTH_FEATURES = [
  {
    path: '/web-messenger.html',
    title: 'Сообщения',
    text: 'Личные и групповые чаты, файлы, реакции и голосовые сообщения',
  },
  {
    path: '/communities.html',
    title: 'Сообщества',
    text: 'Обсуждения, роли, правила и инструменты модерации',
  },
  {
    path: '/voice-and-video.html',
    title: 'Звонки',
    text: 'Голосовая и видеосвязь, а также пространственные аудиокомнаты',
  },
  {
    path: '/about.html',
    title: 'На всех устройствах',
    text: 'Веб-версия, приложения для Windows и Android',
  },
]

// Пароль гостевого аккаунта: случайный, пользователю не показывается. Он нужен только
// здесь и сейчас — сервер сохранит его хэш, а bootstrapWithPassword зашифрует им приватный
// ключ E2EE. Дальше гость живёт на токене; свои логин/пароль задаст при «закреплении».
function randomGuestPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s).replace(/[+/=]/g, '')
}

export default function Login({ onAuth }: Props) {
  const { language } = useLanguage()
  const [mode, setMode] = useState<'login' | 'register' | 'recover' | 'qr'>('login')
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  // Текст ошибки, к которой приложена подсказка «Впервые здесь?». Храним сам текст, а не
  // флажок: ошибку сбрасывают в десятке мест, и подсказка должна уходить вместе с ней.
  const [signupHintFor, setSignupHintFor] = useState<string | null>(null)
  const showSignupHint = mode === 'login' && error !== '' && error === signupHintFor
  const [busy, setBusy] = useState(false)
  // Свежий код восстановления (после регистрации или первого входа аккаунта, у которого
  // кода ещё не было) + вход, отложенный до момента, когда человек подтвердит, что сохранил.
  const [freshCode, setFreshCode] = useState<{
    code: string
    username: string
    userId: string
    isNewAccount: boolean
    // Код выдан взамен только что использованного при возврате доступа — это третий
    // повод показать экран, и объяснять его надо иначе, чем два первых.
    afterRecovery?: boolean
  } | null>(null)
  const [pendingAuth, setPendingAuth] = useState<{ token: string; user: User } | null>(null)
  const [codeCopied, setCodeCopied] = useState(false)
  // Восстановление доступа: код и новый пароль. Живут отдельно от полей входа —
  // человек попадает сюда из формы входа, и подставлять туда набранное не надо.
  const [recoveryCode, setRecoveryCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newPasswordAgain, setNewPasswordAgain] = useState('')
  const recoveryFileInput = useRef<HTMLInputElement>(null)
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [shareStatus, setShareStatus] = useState<'idle' | 'shared' | 'copied' | 'failed'>('idle')
  const isNative = Capacitor.isNativePlatform()
  const isInstalledApp = isNative || IS_DESKTOP

  useEffect(() => {
    if (isInstalledApp) return

    const onBeforeInstall = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => {
      setInstallPrompt(null)
      reachMarketingGoal('pwa_installed')
    }

    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [isInstalledApp])

  // Подтверждение об отправке — временное: кнопкой можно поделиться ещё раз.
  // Сообщение об ошибке оставляем висеть, в нём ссылка для ручного копирования.
  useEffect(() => {
    if (shareStatus !== 'shared' && shareStatus !== 'copied') return
    const timer = setTimeout(() => setShareStatus('idle'), 3000)
    return () => clearTimeout(timer)
  }, [shareStatus])

  async function installPwa() {
    if (!installPrompt) return
    reachMarketingGoal('pwa_install_clicked')
    await installPrompt.prompt()
    await installPrompt.userChoice
    setInstallPrompt(null)
  }

  async function shareTarnVeil() {
    const data = {
      title: 'TarnVeil',
      text: language === 'en'
        ? 'Try TarnVeil — a free messenger with communities, voice rooms, and video calls. You can join as a guest without signing up.'
        : 'Попробуй TarnVeil — бесплатный мессенджер с сообществами, голосовыми комнатами и видеозвонками. Можно зайти гостем без регистрации.',
      url: 'https://tarnveil.ru/',
    }
    reachMarketingGoal('share_clicked')

    try {
      if (navigator.share) {
        await navigator.share(data)
        setShareStatus('shared')
        return
      }
      await navigator.clipboard.writeText(`${data.text} ${data.url}`)
      setShareStatus('copied')
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setShareStatus('failed')
    }
  }

  function downloadFreshCode() {
    if (!freshCode) return
    const blob = new Blob([recoveryCodeFileContents(freshCode.code, freshCode.username)], {
      type: 'text/plain;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-recovery-${freshCode.username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    markRecoveryCodeSaved(freshCode.userId)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    // Те же правила, что на сервере (lib/auth.ts): проверяем ЗДЕСЬ, потому что каждая
    // неудачная попытка тратит лимит регистраций по IP — промахнувшись пару раз в форме,
    // человек упирался в «слишком много попыток» вместо подсказки, что не так.
    const localError = mode === 'register'
      ? registerFormError(username, password)
      : loginFormError(username, password)
    if (localError) {
      setError(localError)
      // С пустыми полями «Войти» жмёт в основном новичок: пришёл по рекламе или ссылке,
      // аккаунта нет, а форма встречает словами «С возвращением!». Ему нужна подсказка
      // про регистрацию, а не просьба вписать пароль, которого у него нет.
      setSignupHintFor(mode === 'login' ? localError : null)
      return
    }
    setBusy(true)
    try {
      const data =
        mode === 'login'
          ? await api.login(username, password)
          : await api.register(username, password, displayName)
      await finishMarketingConversion(mode === 'register' ? 'registration_succeeded' : 'login_succeeded')
      // Recovery codes shown next are private too; stop recording before they exist.
      stopMetrika()
      // Подготовить ключи E2EE лички ДО входа в приложение (пароль доступен только тут):
      // создаём пару при регистрации / расшифровываем приватный ключ при входе. Не критично —
      // если не выйдет, личка просто будет работать без сквозного шифрования.
      // Код заводим и при обычном входе — тем, у кого его ещё нет (аккаунты старше самой
      // возможности). Исключение — вход по временному паролю: впереди обязательная смена,
      // и там человеку предлагают ВВЕСТИ код, так что выдавать новый посреди восстановления
      // значило бы сбивать с толку. Такой аккаунт получит код при следующем входе.
      const { recoveryCode } = await bootstrapWithPassword(data.token, data.user.id, password, {
        issueRecoveryCode: !data.user.mustChangePassword
      })
      // Медиа-токен для картинок /uploads/ — ДО onAuth, чтобы первый рендер
      // приложения сразу строил адреса с подписью (иначе 401 до следующего /auth/me)
      setMediaToken(data.mediaToken)
      // Код показываем ровно один раз и до входа в приложение: на сервере лежит только
      // обёртка, второй раз показать его будет неоткуда.
      if (recoveryCode) {
        setFreshCode({
          code: recoveryCode,
          username: data.user.username,
          userId: data.user.id,
          isNewAccount: mode === 'register'
        })
        // Пока не скачал и не скопировал — считаем, что прошёл мимо: «Я сохранил код»
        // нажимается одним движением, а второго показа не будет. Экран первого входа
        // по этой отметке напомнит.
        markRecoveryCodeShown(data.user.id)
        setPendingAuth({ token: data.token, user: data.user })
        return
      }
      onAuth(data.token, data.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Что-то пошло не так')
    } finally {
      setBusy(false)
    }
  }

  // Код чаще хранят файлом, чем помнят: файл выдавался при первом входе (см.
  // recoveryCodeFileContents). Достаём код из него поиском по образцу — человек
  // подсовывает файл целиком, а не выискивает в нём строку.
  async function pickRecoveryFile(file: File | undefined) {
    if (!file) return
    const found = extractRecoveryCode(await file.text())
    if (!found) {
      setError('В этом файле кода восстановления нет')
      return
    }
    setError('')
    setRecoveryCode(found)
  }

  // Возврат доступа по коду. Порядок шагов тут важен и неочевиден:
  //  1) сервер меняет пароль по ОТПЕЧАТКУ кода и отдаёт свежий токен;
  //  2) код открывает серверную обёртку приватного ключа — возвращается переписка;
  //  3) ключ перешифровывается новым паролём, иначе следующий вход его не откроет;
  //  4) выдаём НОВЫЙ код: прежний только что прошёл через руки и, возможно, чужие.
  // Шаг 2 обязан идти после 1 — обёртку отдают только по токену.
  async function submitRecovery(event: FormEvent) {
    event.preventDefault()
    setError('')
    const localError = recoverFormError(username, recoveryCode, newPassword, newPasswordAgain)
    if (localError) {
      setError(localError)
      return
    }
    setBusy(true)
    try {
      const verifier = await deriveRecoveryVerifier(recoveryCode)
      const data = await api.recover(username.trim(), verifier, newPassword)
      e2eeConfigure(data.token, data.user.id)
      setMediaToken(data.mediaToken)

      // Доступ в аккаунт уже вернули. Дальше идёт переписка, и её потеря — не повод
      // выкидывать человека обратно на форму: пароль-то сменён, войти он сможет.
      let historyRestored = true
      try {
        await recoverWithCode(recoveryCode)
        await rewrapForNewPassword(newPassword, data.token)
        await ensureMasterKey(newPassword)
      } catch {
        historyRestored = false
      }

      let freshRecoveryCode: string | null = null
      try {
        freshRecoveryCode = await createRecoveryCode(newPassword)
      } catch {
        /* не вышло — предложим создать в настройках, доступ уже возвращён */
      }

      if (freshRecoveryCode) {
        setFreshCode({
          code: freshRecoveryCode,
          username: data.user.username,
          userId: data.user.id,
          isNewAccount: false,
          afterRecovery: true,
        })
        markRecoveryCodeShown(data.user.id)
        setPendingAuth({ token: data.token, user: data.user })
        return
      }
      if (!historyRestored) {
        setError('Пароль изменён, но прежнюю переписку открыть не удалось. Войдите с новым паролем.')
        setMode('login')
        return
      }
      onAuth(data.token, data.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось восстановить доступ')
    } finally {
      setBusy(false)
    }
  }

  // Гостевой вход: без формы — сервер генерирует логин, пароль случайный (см. randomGuestPassword)
  async function enterAsGuest() {
    setError('')
    setBusy(true)
    try {
      const guestPassword = randomGuestPassword()
      const data = await api.guest(guestPassword)
      await bootstrapWithPassword(data.token, data.user.id, guestPassword)
      setMediaToken(data.mediaToken)
      await finishMarketingConversion('guest_succeeded')
      stopMetrika()
      onAuth(data.token, data.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Что-то пошло не так')
    } finally {
      setBusy(false)
    }
  }

  // Экран кода восстановления перекрывает форму целиком: пропустить его нельзя, иначе
  // человек уйдёт в приложение и никогда сюда не вернётся — а повторно показать код
  // неоткуда, на сервере лежит только обёртка.
  if (freshCode) {
    return (
      <main className="auth-page auth-page--compact">
        <LanguageSwitcher className="language-switcher--auth" />
        <section className="auth-card auth-recovery" aria-labelledby="auth-recovery-title">
          <img className="auth-intro-logo" src={logoUrl} alt="" width={64} height={64} />
          <h1 id="auth-recovery-title">Сохраните код восстановления аккаунта</h1>
          {freshCode.afterRecovery ? (
            <p className="auth-recovery-lead">
              Доступ возвращён, пароль изменён. Прежний код больше не действует — сохраните
              этот вместо него.
            </p>
          ) : !freshCode.isNewAccount ? (
            // Экран возникает посреди обычного входа, поэтому первым делом объясняем,
            // откуда он взялся: иначе это выглядит как требование неизвестно чего.
            <p className="auth-recovery-lead">
              Мы только что создали код для вашего аккаунта — раньше его не было.
            </p>
          ) : null}
          <p className="auth-recovery-lead">
            Личная переписка зашифрована ключом, который закрыт вашим паролем. Если пароль
            забудется, а вы зайдёте с другого устройства, открыть переписку можно будет
            только этим кодом. Он показывается один раз.
          </p>
          <code className="auth-recovery-code">{freshCode.code}</code>
          <div className="auth-recovery-actions">
            <button type="button" className="primary" onClick={downloadFreshCode}>
              Скачать файлом
            </button>
            <button
              type="button"
              className="auth-guest-btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(freshCode.code)
                  setCodeCopied(true)
                  markRecoveryCodeSaved(freshCode.userId)
                } catch {
                  setError('Не удалось скопировать — сохраните код вручную')
                }
              }}
            >
              {codeCopied ? 'Скопировано ✓' : 'Копировать'}
            </button>
          </div>
          <button
            type="button"
            className="link"
            onClick={() => {
              if (pendingAuth) onAuth(pendingAuth.token, pendingAuth.user)
            }}
          >
            Я сохранил код — продолжить
          </button>
          {error && <div className="error" role="alert">{error}</div>}
        </section>
      </main>
    )
  }

  return (
    // Android использует ту же адаптивную страницу, что и мобильный браузер.
    // Compact-режим нужен desktop-оболочкам, где маркетинговый блок внутри приложения лишний.
    <main className={`auth-page${IS_DESKTOP ? ' auth-page--compact' : ''}`}>
      <LanguageSwitcher className="language-switcher--auth" />
      {!IS_DESKTOP && (
        <section className="auth-intro" aria-labelledby="auth-intro-title">
          <img className="auth-intro-logo" src={logoUrl} alt="" width={92} height={92} />
          <p className="auth-eyebrow">Общение без лишнего шума</p>
          <h1 id="auth-intro-title">Чат и голосовые комнаты для вашей компании</h1>
          <p className="auth-intro-lead">
            Соберите друзей в TarnVeil: переписывайтесь, созванивайтесь и показывайте экран. В браузере, Windows и Android.
          </p>
          <div className="auth-hero-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => {
              reachMarketingGoal('guest_started')
              void enterAsGuest()
            }}>Попробовать без регистрации</button>
            <a href={`${appOrigin()}/keyboard-noise-demo.html`} onClick={() => reachMarketingGoal('demo_opened')}>Послушать шумоподавление →</a>
          </div>
          <p className="auth-hero-note">Бесплатно · можно начать без установки</p>
          <figure className="auth-preview">
            <img src={`${appOrigin()}/product/voice-room.webp`} alt="Голосовая комната TarnVeil: участники, микрофон и демонстрация экрана" width={1200} height={750} />
            <figcaption>Голосовая комната. На скриншоте — демонстрационные участники.</figcaption>
          </figure>
          <ul className="auth-features">
            {AUTH_FEATURES.map(feature => (
              <li key={feature.path}>
                <a href={`${appOrigin()}${feature.path}`} target="_blank" rel="noreferrer">
                  <strong>{feature.title}</strong>
                  <span>{feature.text}</span>
                </a>
              </li>
            ))}
          </ul>
          <div className="auth-intro-actions">
            <a className="auth-more" href="/about.html">Подробнее о возможностях TarnVeil →</a>
            <button type="button" className="auth-share" onClick={shareTarnVeil}>
              {shareStatus === 'shared'
                ? 'Отправлено ✓'
                : shareStatus === 'copied'
                  ? 'Ссылка скопирована ✓'
                  : shareStatus === 'failed'
                    ? 'Скопируйте: tarnveil.ru'
                    : 'Поделиться TarnVeil'}
            </button>
          </div>
        </section>
      )}
      <form className="auth-card" onSubmit={mode === 'qr' ? (e) => e.preventDefault() : mode === 'recover' ? submitRecovery : submit}>
        {/* Логотип в карточке: в приложении (native) и в мобильном вебе, где карточка идёт
            первой. На десктоп-вебе логотип уже в левом интро — там скрыт через CSS. */}
        {!IS_DESKTOP && (
          <img className="auth-logo" src={logoUrl} alt="TarnVeil" width={108} height={108} />
        )}
        <div className="auth-mobile-heading">
          <p className="auth-eyebrow">Общение без лишнего шума</p>
          <h1>TarnVeil — мессенджер для общения и сообществ</h1>
        </div>
        {isInstalledApp ? <h1 className="logo">TarnVeil</h1> : <div className="logo">TarnVeil</div>}
        <p className="subtitle">
          {mode === 'login'
            ? 'Вход в аккаунт'
            : mode === 'register'
              ? 'Создай аккаунт'
              : mode === 'qr'
                ? 'Вход по QR-коду'
                : 'Возврат доступа'}
        </p>

        {mode === 'recover' && (
          <p className="auth-hint">
            Введите код восстановления аккаунта — тот, что выдавался при первом входе. Он вернёт и доступ,
            и переписку. Все прежние сеансы будут завершены.
          </p>
        )}

        {/* ym-disable-keys на всех полях формы: экран входа публичный, Метрика на нём
            работает, а в счётчике включено «Записывать все поля» — без этого класса
            логин уходил бы в запись Вебвизора посимвольно. Пароль Метрика маскирует
            сама (type="password"), но класс ставим и там: на случай, если поле когда-то
            станет переключаемым «показать пароль». */}
        {mode !== 'qr' && (
          <>
        <label>{mode === 'register' ? 'Логин (для входа)' : 'Имя пользователя'}</label>
        <input
          className="ym-disable-keys"
          aria-label={mode === 'register' ? 'Логин (для входа)' : 'Имя пользователя'}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="например, alex"
          autoComplete="username"
          autoFocus={isInstalledApp}
        />

        {mode === 'register' && (
          <>
            <label>Ник для отображения (необязательно)</label>
            <input
              className="ym-disable-keys"
              aria-label="Ник для отображения"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="как тебя видят в чатах"
              autoComplete="nickname"
            />
          </>
        )}

        {mode === 'recover' ? (
          <>
            <label>Код восстановления аккаунта</label>
            <input
              className="ym-disable-keys"
              aria-label="Код восстановления"
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value)}
              placeholder="abcde-fghij-klmno-pqrst-uvwxy"
              autoComplete="off"
              spellCheck={false}
            />
            {/* Файл принимаем наравне с вводом: код выдавался и файлом, а переписывать
                25 символов с экрана на экран — верный способ ошибиться. */}
            <input
              ref={recoveryFileInput}
              type="file"
              accept=".txt,text/plain"
              hidden
              onChange={(e) => {
                void pickRecoveryFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <button type="button" className="link" onClick={() => recoveryFileInput.current?.click()}>
              Загрузить файл с кодом
            </button>

            <label>Новый пароль</label>
            <input
              className="ym-disable-keys"
              type="password"
              aria-label="Новый пароль"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="минимум 10 символов"
              autoComplete="new-password"
            />

            <label>Новый пароль ещё раз</label>
            <input
              className="ym-disable-keys"
              type="password"
              aria-label="Новый пароль ещё раз"
              value={newPasswordAgain}
              onChange={(e) => setNewPasswordAgain(e.target.value)}
              placeholder="повторите пароль"
              autoComplete="new-password"
            />
          </>
        ) : (
          <>
            <label>Пароль</label>
            <input
              className="ym-disable-keys"
              type="password"
              aria-label="Пароль"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="минимум 10 символов"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />
          </>
        )}
          </>
        )}

        {mode === 'qr' && (
          <QrLogin
            onDone={(token, qrUser, mediaToken) => {
              setMediaToken(mediaToken)
              stopMetrika()
              onAuth(token, qrUser)
            }}
          />
        )}

        {error && <div className="error">{error}</div>}
        {/* Ссылка «Нет аккаунта? Создать» стоит в самом низу — на телефоне, повёрнутом
            боком, её не видно вовсе. Поэтому дублируем путь к регистрации прямо у ошибки. */}
        {showSignupHint && (
          <p className="auth-signup-hint">
            Впервые здесь?{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                reachMarketingGoal('registration_started')
                setMode('register')
                setError('')
              }}
            >
              Создать аккаунт
            </button>
          </p>
        )}

        {mode !== 'qr' && (
          <button type="submit" className="primary" disabled={busy}>
            {busy
              ? 'Подождите…'
              : mode === 'login'
                ? 'Войти'
                : mode === 'register'
                  ? 'Зарегистрироваться'
                  : 'Вернуть доступ'}
          </button>
        )}

        {/* Ссылка живёт прямо под кнопкой входа: человек ищет её ровно в тот момент,
            когда пароль не подошёл, и искать её среди прочих ссылок внизу он не станет. */}
        {mode === 'login' && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode('recover')
              setError('')
            }}
          >
            Забыли пароль?
          </button>
        )}

        {mode === 'login' && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode('qr')
              setError('')
            }}
          >
            Войти по QR-коду с телефона
          </button>
        )}

        {/* Гостевой вход — вторичная кнопка сразу под основной: новичок с инвайт-ссылки
            должен увидеть путь «попробовать без регистрации», не выискивая его в ссылках */}
        {/* На экране возврата доступа гостевой вход не предлагаем: человек пришёл
            за СВОИМ аккаунтом, и «зайти гостем» тут не ответ, а увод в сторону. */}
        {mode !== 'recover' && mode !== 'qr' && (
          <>
            <div className="auth-divider">
              <span>или</span>
            </div>
            <button
              type="button"
              className="auth-guest-btn"
              onClick={() => {
                reachMarketingGoal('guest_started')
                void enterAsGuest()
              }}
              disabled={busy}
            >
              <img src={logoUrl} alt="" width={18} height={18} aria-hidden="true" />
              Заглянуть как гость — без регистрации
            </button>
          </>
        )}

        <button
          type="button"
          className="link"
          onClick={() => {
            if (mode === 'login') reachMarketingGoal('registration_started')
            setMode(mode === 'login' ? 'register' : 'login')
            setError('')
          }}
        >
          {mode === 'login' ? 'Нет аккаунта? Создать' : mode === 'qr' ? 'Войти паролем' : 'Уже есть аккаунт? Войти'}
        </button>

        {mode === 'recover' && (
          <p className="auth-hint">
            Код не сохранился? Восстановить доступ может только администратор — напишите ему.
          </p>
        )}

        {/* PWA — бесплатный путь установки без EXE и предупреждений Windows Defender. */}
        {installPrompt && !isInstalledApp && (
          <button type="button" className="download-app pwa" onClick={() => void installPwa()}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42l2.3 2.3V4a1 1 0 0 1 1-1Z" />
              <path d="M5 18a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z" />
            </svg>
            Установить без скачивания
          </button>
        )}
        {/* Внутри десктопного приложения кнопка «для Windows» не нужна — оно уже установлено */}
        {!isNative && !IS_DESKTOP && (
          <a
            className="download-app windows"
            href={WINDOWS_SETUP_DOWNLOAD_URL}
            onClick={() => reachMarketingGoal('windows_download')}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M3 5.5 10.5 4.4v7.1H3V5.5Zm0 13 7.5 1.1v-7H3v5.9ZM11.5 4.25 21 3v8.5h-9.5v-7.25Zm0 15.5L21 21v-8.5h-9.5v7.25Z" />
            </svg>
            Скачать приложение для Windows
          </a>
        )}
        {!isNative && (
          <a
            className="download-app"
            href={ANDROID_APK_DOWNLOAD_URL}
            onClick={() => reachMarketingGoal('android_download')}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1Z" />
              <path d="M5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z" />
            </svg>
            Скачать приложение для Android
          </a>
        )}
        {!isNative && (
          <p className="auth-hint">
            Установщики приходят с GitHub Releases официального репозитория.{' '}
            <a href={WINDOWS_SETUP_MIRROR_URL}>Зеркало на tarnveil.ru</a> — если GitHub недоступен.
          </p>
        )}

        {/* Абсолютный адрес: в Electron/Android страница открыта не с прод-домена,
            и относительный /privacy.html вёл бы в никуда. Путь зависит от языка:
            статическую страницу переводчик интерфейса не достаёт */}
        <a
          className="login-privacy"
          href={`${appOrigin()}${privacyPolicyPath(language)}`}
          target="_blank"
          rel="noreferrer"
        >
          Политика конфиденциальности
        </a>
      </form>
    </main>
  )
}
