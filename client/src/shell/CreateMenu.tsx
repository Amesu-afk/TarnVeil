import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/ui/Icon'

// Выпадающее меню «Создать» из навбара.
// Пока действия просто ведут на нужный раздел — реальные потоки создания
// (новый диалог, групповой чат, новое сообщество, вступление по коду) подключим позже.
export default function CreateMenu({ onClose }: { onClose: () => void }) {
  const nav = useNavigate()
  function go(path: string) {
    onClose()
    nav(path)
  }
  // Принимает и голый код (aB3dEfGh), и полную ссылку (…/#/join/aB3dEfGh) — вытаскиваем код
  // после "join/", если он там есть, иначе считаем весь ввод кодом. JoinPage сам вступит.
  function joinByLink() {
    onClose()
    const raw = window.prompt('Вставьте код приглашения или ссылку:')
    if (!raw) return
    const trimmed = raw.trim()
    const match = trimmed.match(/join\/([^/?#]+)/)
    const code = match ? match[1] : trimmed
    if (code) nav(`/join/${code}`)
  }

  return (
    <div className="create-menu" role="menu">
      <div className="cm-head">
        <div>
          <div className="cm-title">Создать</div>
          <div className="cm-sub">Выберите действие</div>
        </div>
        <button className="cm-x" onClick={onClose} aria-label="Закрыть">
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="cm-group">Личное общение</div>
      <button className="cm-item" onClick={() => go('/messages')}>
        <span className="cm-ic">
          <Icon name="message-plus" />
        </span>
        <span className="cm-text">
          <b>Новое сообщение</b>
          <i>Написать другу или пользователю</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>
      <button className="cm-item" onClick={() => go('/messages')}>
        <span className="cm-ic">
          <Icon name="group" />
        </span>
        <span className="cm-text">
          <b>Групповой диалог</b>
          <i>Создать приватную беседу</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>

      <div className="cm-group">Сообщества</div>
      <button className="cm-item" onClick={() => go('/communities')}>
        <span className="cm-ic">
          <Icon name="community-plus" />
        </span>
        <span className="cm-text">
          <b>Создать сообщество</b>
          <i>Новое пространство для людей</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>
      <button className="cm-item" onClick={joinByLink}>
        <span className="cm-ic">
          <Icon name="link" />
        </span>
        <span className="cm-text">
          <b>Присоединиться по ссылке</b>
          <i>Введите приглашение</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>

      <div className="cm-foot">
        <Icon name="communities" size={16} />
        <span>Обсуждение создаётся внутри выбранного сообщества</span>
        <button className="cm-link" onClick={() => go('/communities')}>
          Перейти в сообщества
        </button>
      </div>
    </div>
  )
}
