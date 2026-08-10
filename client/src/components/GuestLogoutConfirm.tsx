import Modal from './ui/Modal'

// Предупреждение при выходе из гостевого аккаунта. У гостя нет известного ему пароля —
// выход стирает токен, и войти в этот аккаунт снова невозможно (переписка и сообщества
// теряются безвозвратно). Показывается из TopNav и из настроек (кнопки «Выйти»).
//
// portal + свой оверлей обязательны: из настроек диалог открывается поверх их окна
// (z-index 220), а на мобилке настройки — непрозрачный лист во весь экран. Без этого
// подтверждение уезжает ПОД настройки, и нажатие «Выйти из аккаунта» выглядит как
// «ничего не произошло». Та же грабля уже была у подгонки аватара.
export default function GuestLogoutConfirm({ onConfirm, onClose }: { onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal
      title="Выйти из гостевого аккаунта?"
      onClose={onClose}
      width={440}
      overlayClassName="guest-logout-overlay"
      portal
    >
      <div className="settings-hint">
        Это гостевой аккаунт — у него нет пароля. После выхода войти в него снова будет
        невозможно: переписка, друзья и сообщества потеряются безвозвратно.
      </div>
      <div className="settings-hint" style={{ marginTop: 8 }}>
        Чтобы сохранить аккаунт, сначала закрепи логин и пароль: Настройки → Аккаунт.
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
        <button type="button" className="primary small" onClick={onClose}>
          Остаться
        </button>
        <button type="button" className="btn-danger small" onClick={onConfirm}>
          Всё равно выйти
        </button>
      </div>
    </Modal>
  )
}
