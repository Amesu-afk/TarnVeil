import { useState } from 'react'
import Modal from '../components/ui/Modal'
import { api } from '../lib/net/api'
import SettingsNotificationsPanel from './SettingsNotificationsPanel'
import SettingsLanguagePanel from './SettingsLanguagePanel'
import SettingsPrivacyPanel from './SettingsPrivacyPanel'
import SettingsUpdatesPanel from './SettingsUpdatesPanel'
import SettingsAboutPanel from './SettingsAboutPanel'
import SettingsAccountPanel from './SettingsAccountPanel'
import SettingsProfilePanel from './SettingsProfilePanel'
import SettingsVoicePanel from './SettingsVoicePanel'
import { useDesktopUpdate } from '../components/DesktopUpdatePrompt'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
import { useAndroidUpdate } from '../components/AndroidUpdatePrompt'

export type SettingsTab = 'profile' | 'voice' | 'notifications' | 'language' | 'privacy' | 'updates' | 'about' | 'account'

// Навигация — только текст (без иконок): у активного пункта акцентная полоса слева.
// sub — подзаголовок в шапке активного раздела.
const TABS: { id: SettingsTab; label: string; sub: string }[] = [
  { id: 'profile', label: 'Профиль', sub: 'Как вас видят другие' },
  { id: 'voice', label: 'Голос и звук', sub: 'Устройства и обработка микрофона' },
  { id: 'notifications', label: 'Уведомления', sub: 'Что присылать в push' },
  { id: 'language', label: 'Язык и перевод', sub: 'Язык интерфейса и перевод сообщений' },
  { id: 'privacy', label: 'Приватность', sub: 'Блокировки и данные' },
  { id: 'updates', label: 'Обновление', sub: 'Проверка версии и установка новых сборок' },
  { id: 'about', label: 'Что нового', sub: 'Версия сборки и история изменений' },
  { id: 'account', label: 'Аккаунт', sub: 'Пароль, сессия и удаление' },
]

// Настройки аккаунта, разбитые на вкладки (навигация слева, как в Discord):
// профиль, голос и звук, уведомления, приватность, аккаунт.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»);
// initialTab — чтобы гостевой баннер открывал сразу вкладку «Аккаунт».
// Тон — точным числом, шум — округлённо и с «≈»: у щелчка нет частоты, у него
// есть центр энергии, и точность до герца тут была бы враньём.

export default function SettingsModal({ onClose, initialTab }: { onClose: () => void; initialTab?: SettingsTab }) {
  const { user, token, onUserUpdate } = useAppCtx()
  const androidUpdate = useAndroidUpdate()
  const desktopUpdate = useDesktopUpdate()

  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'profile')
  const [msg, setMsg] = useState('')

  const [updateMessage, setUpdateMessage] = useState('')

  // Сообщение-результат относится к конкретному действию — при смене вкладки убираем
  function switchTab(next: SettingsTab) {
    setTab(next)
    setMsg('')
    // Раскрытый логин и пароль кода прячут сами панели при размонтировании.
  }


  async function toggleNotifPref(key: 'notifyDm' | 'notifyMention' | 'notifyCall' | 'notifyEvent' | 'dndEnabled') {
    try {
      const d = await api.updateNotificationPrefs({ [key]: !user[key] }, token)
      onUserUpdate(d.user)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить настройки уведомлений')
    }
  }

  const activeMeta = TABS.find((t) => t.id === tab)!

  async function checkAndroidUpdate() {
    setUpdateMessage('')
    const result = await androidUpdate.checkForUpdates(true)
    if (result === 'available') setUpdateMessage('Найдена новая версия — открылось окно обновления.')
    if (result === 'current') setUpdateMessage('У вас установлена последняя версия TarnVeil.')
    if (result === 'unsupported') setUpdateMessage('Проверка APK доступна только в приложении TarnVeil для Android.')
    if (result === 'error') setUpdateMessage(androidUpdate.error || 'Не удалось проверить обновления. Повторите позже.')
  }

  async function checkDesktopUpdate() {
    setUpdateMessage('')
    const result = await desktopUpdate.checkForUpdates(true)
    if (result === 'available') setUpdateMessage('Найдена новая версия — открылось окно обновления.')
    if (result === 'current') setUpdateMessage('У вас установлена последняя версия TarnVeil.')
    if (result === 'unsupported') setUpdateMessage('Проверка доступна только в приложении TarnVeil для Windows.')
    if (result === 'error') setUpdateMessage(desktopUpdate.error || 'Не удалось проверить обновления. Повторите позже.')
  }

  return (
    <>
      <Modal
        title="Настройки"
        onClose={onClose}
        width={720}
        className="settings-modal"
        overlayClassName="settings-overlay"
        portal
      >
      <div className="settings-layout">
        <nav className="settings-nav">
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              className={cx('settings-nav-btn', tab === t.id && 'active')}
              onClick={() => switchTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="settings-content">
          {/* На телефонном «Профиле» шапка не нужна: заголовок там и так скрыт
              (его дублирует подсвеченная вкладка), а подпись «Как вас видят другие»
              ничего не добавляет к аватару с именем прямо под ней. У остальных
              разделов подпись остаётся единственной поясняющей строкой. */}
          {tab !== 'profile' && (
            <header className="settings-head">
              <h3>{activeMeta.label}</h3>
              <p>{activeMeta.sub}</p>
            </header>
          )}

          {/* «Профиль» — одна раскладка на все ширины: шапка с аватаром, разделы
              карточками и ОДНА кнопка сохранения внизу. Раньше их было две, и
              широкая осталась в прежнем плоском виде с отдельной кнопкой
              «Сохранить» у каждого поля - две разметки одного экрана расходились
              при каждой правке. Стили .prof-m никогда не были привязаны к ширине. */}
          {tab === 'profile' && <SettingsProfilePanel />}

          {tab === 'voice' && <SettingsVoicePanel />}

          {tab === 'notifications' && (
            <SettingsNotificationsPanel user={user} onToggle={toggleNotifPref} />
          )}

          {tab === 'language' && <SettingsLanguagePanel />}

          {tab === 'privacy' && <SettingsPrivacyPanel />}

          {tab === 'updates' && (
            <SettingsUpdatesPanel
              desktopUpdate={desktopUpdate}
              androidUpdate={androidUpdate}
              updateMessage={updateMessage}
              onCheckDesktop={() => void checkDesktopUpdate()}
              onCheckAndroid={() => void checkAndroidUpdate()}
              onOpenAbout={() => switchTab('about')}
            />
          )}

          {tab === 'about' && <SettingsAboutPanel />}

          {tab === 'account' && <SettingsAccountPanel onClose={onClose} />}

          {msg && <div className="add-friend-msg" style={{ marginTop: 10 }}>{msg}</div>}
        </div>
      </div>
      </Modal>
    </>
  )
}
