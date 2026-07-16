import { useState } from 'react'
import { useAppCtx } from '../app/AppContext'
import { Icon } from '../components/ui/Icon'
import SettingsModal from './SettingsModal'

// Плашка над контентом для гостевого аккаунта: он живёт только на токене этого устройства,
// и об этом надо честно предупреждать. «Закрепить» открывает настройки сразу на вкладке
// «Аккаунт» (форма закрепления). Крестик прячет плашку до конца сессии вкладки —
// напоминание вернётся при следующем запуске, пока аккаунт не закреплён.
export default function GuestBanner() {
  const { user } = useAppCtx()
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('guest-banner-hidden') === '1')
  const [settingsOpen, setSettingsOpen] = useState(false)

  // Модалка живёт независимо от плашки: после закрепления isGuest гаснет и плашка
  // исчезает, но открытые настройки должны остаться — там сообщение «Аккаунт закреплён ✓».
  return (
    <>
      {user.isGuest && !hidden && (
        <div className="guest-banner">
          <span className="guest-banner-text">
            Гостевой аккаунт: он существует только на этом устройстве. Закрепи логин и пароль, чтобы не потерять его.
          </span>
          <button type="button" className="guest-banner-btn" onClick={() => setSettingsOpen(true)}>
            Закрепить
          </button>
          <button
            type="button"
            className="guest-banner-x"
            aria-label="Скрыть"
            onClick={() => {
              sessionStorage.setItem('guest-banner-hidden', '1')
              setHidden(true)
            }}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} initialTab="account" />}
    </>
  )
}
