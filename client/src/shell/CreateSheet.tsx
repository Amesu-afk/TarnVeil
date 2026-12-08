import { Icon } from '../components/ui/Icon'
import BottomSheet from '../components/ui/BottomSheet'
import type { CreateFlow } from './CreateFlows'

// Нижняя шторка «Создать» (мобильный аналог дропдауна из TopNav).
// Пункты открывают те же потоки, что и на десктопе (см. CreateFlows), через onPick —
// само состояние открытой модалки держит родитель (MobileNav).
// Escape, focus trap, блокировку прокрутки и свайп вниз даёт общий BottomSheet.
export default function CreateSheet({ onClose, onPick }: { onClose: () => void; onPick: (flow: CreateFlow) => void }) {
  return (
    <BottomSheet title="Создать" onClose={onClose}>
      <p className="m-sheet-sub">Что вы хотите сделать?</p>

      <div className="m-sheet-group">
        <span className="m-sheet-group-ic">
          <Icon name="chat" size={16} />
        </span>
        Личное общение
      </div>
      <div className="m-sheet-card">
        <button className="m-sheet-item" onClick={() => onPick('new-message')}>
          <span className="m-sheet-ic">
            <Icon name="message-plus" />
          </span>
          <span className="m-sheet-text">
            <b>Новое сообщение</b>
            <i>Написать другу или пользователю</i>
          </span>
          <Icon name="chevron-right" size={20} className="m-sheet-arrow" />
        </button>
        <button className="m-sheet-item" onClick={() => onPick('group-dm')}>
          <span className="m-sheet-ic">
            <Icon name="group" />
          </span>
          <span className="m-sheet-text">
            <b>Групповой диалог</b>
            <i>Создать приватную беседу</i>
          </span>
          <Icon name="chevron-right" size={20} className="m-sheet-arrow" />
        </button>
      </div>

      <div className="m-sheet-group">
        <span className="m-sheet-group-ic">
          <Icon name="communities" size={16} />
        </span>
        Сообщества
      </div>
      <div className="m-sheet-card">
        <button className="m-sheet-item" onClick={() => onPick('community')}>
          <span className="m-sheet-ic">
            <Icon name="community-plus" />
          </span>
          <span className="m-sheet-text">
            <b>Создать сообщество</b>
            <i>Новое пространство для людей</i>
          </span>
          <Icon name="chevron-right" size={20} className="m-sheet-arrow" />
        </button>
        <button className="m-sheet-item" onClick={() => onPick('join')}>
          <span className="m-sheet-ic">
            <Icon name="link" />
          </span>
          <span className="m-sheet-text">
            <b>Присоединиться по ссылке</b>
            <i>Введите приглашение</i>
          </span>
          <Icon name="chevron-right" size={20} className="m-sheet-arrow" />
        </button>
      </div>
    </BottomSheet>
  )
}
