import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/ui/Icon'
import type { CreateFlow } from './CreateFlows'

// Выпадающее меню «Создать» из навбара. Пункты открывают соответствующие модалки-потоки
// (см. CreateFlows) через onPick — само состояние открытой модалки держит родитель (TopNav),
// потому что меню закрывается сразу по выбору, а модалка должна пережить его закрытие.
export default function CreateMenu({ onClose, onPick }: { onClose: () => void; onPick: (flow: CreateFlow) => void }) {
  const nav = useNavigate()
  function goCommunities() {
    onClose()
    void nav('/communities')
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
      <button className="cm-item" onClick={() => onPick('new-message')}>
        <span className="cm-ic">
          <Icon name="message-plus" />
        </span>
        <span className="cm-text">
          <b>Новое сообщение</b>
          <i>Написать другу или пользователю</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>
      <button className="cm-item" onClick={() => onPick('group-dm')}>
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
      <button className="cm-item" onClick={() => onPick('community')}>
        <span className="cm-ic">
          <Icon name="community-plus" />
        </span>
        <span className="cm-text">
          <b>Создать сообщество</b>
          <i>Новое пространство для людей</i>
        </span>
        <Icon name="chevron-right" size={18} className="cm-arrow" />
      </button>
      <button className="cm-item" onClick={() => onPick('join')}>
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
        <span>Текстовый канал создаётся внутри выбранного сообщества</span>
        <button className="cm-link" onClick={goCommunities}>
          Перейти в сообщества
        </button>
      </div>
    </div>
  )
}
