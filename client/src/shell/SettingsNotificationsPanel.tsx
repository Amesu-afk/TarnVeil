import type { AppUser } from '../app/AppContext'

export type NotifPrefKey = 'notifyDm' | 'notifyMention' | 'notifyCall' | 'notifyEvent' | 'dndEnabled'

// Вкладка «Уведомления» настроек. Вынесена из SettingsModal: у панели только
// пользовательские флаги и один обработчик переключения.
export default function SettingsNotificationsPanel({
  user,
  onToggle
}: {
  user: Pick<AppUser, NotifPrefKey>
  onToggle: (key: NotifPrefKey) => void
}) {
  return (
    <div className="settings-panel">
      <label className="settings-label">Push-уведомления</label>
      <div className="settings-toggles settings-toggles-flat">
        <label className="toggle-row">
          <span className="toggle-text">
            <span className="toggle-title">Личные сообщения</span>
            <span className="toggle-sub">Push, когда пишут в личку, а ты не в сети</span>
          </span>
          <input type="checkbox" className="toggle-switch" checked={user.notifyDm ?? true} onChange={() => onToggle('notifyDm')} />
        </label>
        <label className="toggle-row">
          <span className="toggle-text">
            <span className="toggle-title">Упоминания</span>
            <span className="toggle-sub">Push на @упоминания в сообществах</span>
          </span>
          <input type="checkbox" className="toggle-switch" checked={user.notifyMention ?? true} onChange={() => onToggle('notifyMention')} />
        </label>
        <label className="toggle-row">
          <span className="toggle-text">
            <span className="toggle-title">Звонки</span>
            <span className="toggle-sub">Push на входящий звонок</span>
          </span>
          <input type="checkbox" className="toggle-switch" checked={user.notifyCall ?? true} onChange={() => onToggle('notifyCall')} />
        </label>
        <label className="toggle-row">
          <span className="toggle-text">
            <span className="toggle-title">События</span>
            <span className="toggle-sub">Напоминание за 15 минут до начала встречи сообщества</span>
          </span>
          <input type="checkbox" className="toggle-switch" checked={user.notifyEvent ?? true} onChange={() => onToggle('notifyEvent')} />
        </label>
        <label className="toggle-row">
          <span className="toggle-text">
            <span className="toggle-title">Не беспокоить</span>
            <span className="toggle-sub">Отключает все push-уведомления, независимо от настроек выше</span>
          </span>
          <input type="checkbox" className="toggle-switch" checked={user.dndEnabled ?? false} onChange={() => onToggle('dndEnabled')} />
        </label>
      </div>
    </div>
  )
}
