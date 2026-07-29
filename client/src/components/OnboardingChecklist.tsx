import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from './ui/Icon'
import SettingsModal from '../shell/SettingsModal'
import { api } from '../lib/api'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import './onboarding.css'

// Чеклист первых шагов на главной. Состояние шагов НЕ хранится — оно выводится из
// реальных данных (аватар, друзья, сообщества, диалоги), поэтому не может разойтись
// с действительностью и не нуждается в миграции. Карточка исчезает сама, когда всё
// сделано; «Скрыть» — на случай, если человек просто не хочет её видеть.
const HIDDEN_KEY = 'tv:onboarding:hidden'

export default function OnboardingChecklist() {
  const nav = useNavigate()
  const { user, token } = useAppCtx()
  const { friends, servers, conversations } = useAppData()
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1')
  const [profileOpen, setProfileOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'profile' | 'account'>('profile')
  // null — ещё не знаем. Пока не знаем, шаг считаем сделанным: мигнуть «сохраните код»
  // тому, у кого код давно есть, хуже, чем показать этот шаг на полсекунды позже.
  const [hasRecoveryCode, setHasRecoveryCode] = useState<boolean | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .keysMe(token)
      .then((keys) => { if (!cancelled) setHasRecoveryCode(!!keys.recoveryEncPrivKey) })
      .catch(() => { if (!cancelled) setHasRecoveryCode(null) })
    return () => { cancelled = true }
  }, [token])

  function openSettings(tab: 'profile' | 'account') {
    setSettingsTab(tab)
    setProfileOpen(true)
  }

  const steps = [
    {
      id: 'avatar',
      title: 'Поставьте аватар',
      hint: 'Так вас узнают в чатах и звонках',
      done: !!user.avatarUrl,
      action: () => openSettings('profile'),
      cta: 'Открыть профиль'
    },
    {
      // Единственный шаг, который нельзя доделать задним числом: код заводится, только
      // пока ключ переписки открыт. Забыл пароль без кода — прежней лички больше нет.
      id: 'recovery',
      title: 'Сохраните код восстановления',
      hint: 'Вернёт переписку, если забудете пароль и зайдёте с другого устройства',
      done: hasRecoveryCode !== false,
      action: () => openSettings('account'),
      cta: 'Создать код'
    },
    {
      id: 'friend',
      title: 'Добавьте первого друга',
      hint: 'Личные сообщения и звонки — только между друзьями',
      done: friends.length > 0,
      action: () => nav('/friends'),
      cta: 'К друзьям'
    },
    {
      id: 'community',
      title: 'Зайдите в сообщество',
      hint: 'Обсуждения, голосовые комнаты и события',
      done: servers.length > 0,
      action: () => nav('/communities'),
      cta: 'К сообществам'
    },
    {
      id: 'message',
      title: 'Напишите первое сообщение',
      hint: 'Начните диалог — переписка шифруется на устройствах',
      done: conversations.length > 0,
      action: () => nav('/messages'),
      cta: 'К сообщениям'
    }
  ]

  const doneCount = steps.filter((s) => s.done).length
  // Всё пройдено — карточка не нужна и без нажатия «Скрыть»
  if (hidden || doneCount === steps.length) return null

  function hide() {
    localStorage.setItem(HIDDEN_KEY, '1')
    setHidden(true)
  }

  const next = steps.find((s) => !s.done)!

  return (
    <>
      <section className="ob-card" aria-label="Первые шаги">
        <div className="ob-head">
          <div>
            <div className="ob-title">Первые шаги</div>
            <div className="ob-sub">
              Готово {doneCount} из {steps.length} — дальше {next.title.toLowerCase()}
            </div>
          </div>
          <button type="button" className="ob-hide" onClick={hide}>
            Скрыть
          </button>
        </div>

        <div className="ob-progress" role="presentation">
          <i style={{ width: `${(doneCount / steps.length) * 100}%` }} />
        </div>

        <ul className="ob-steps">
          {steps.map((step) => (
            <li key={step.id} className={cx('ob-step', step.done && 'done')}>
              <span className="ob-check" aria-hidden>
                {step.done ? <Icon name="check" size={14} /> : <i />}
              </span>
              <div className="ob-step-main">
                <div className="ob-step-title">{step.title}</div>
                <div className="ob-step-hint">{step.hint}</div>
              </div>
              {!step.done && (
                <button type="button" className="ob-step-btn" onClick={step.action}>
                  {step.cta} <Icon name="chevron-right" size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {profileOpen && <SettingsModal initialTab={settingsTab} onClose={() => setProfileOpen(false)} />}
    </>
  )
}
