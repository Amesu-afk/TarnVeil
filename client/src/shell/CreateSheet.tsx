import { useEffect } from 'react'
import { Icon } from '../components/ui/Icon'
import type { CreateFlow } from './CreateFlows'

// Нижняя шторка «Создать» (мобильный аналог дропдауна из TopNav).
// Пункты открывают те же потоки, что и на десктопе (см. CreateFlows), через onPick —
// само состояние открытой модалки держит родитель (MobileNav).
export default function CreateSheet({ onClose, onPick }: { onClose: () => void; onPick: (flow: CreateFlow) => void }) {
  // Закрытие по Esc + блокировка прокрутки фона, пока шторка открыта.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="m-sheet-overlay" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-label="Создать" onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet-grab" />
        <button className="m-sheet-x" onClick={onClose} aria-label="Закрыть">
          <Icon name="close" size={20} />
        </button>

        <div className="m-sheet-head">
          <h2>Создать</h2>
          <p>Что вы хотите сделать?</p>
        </div>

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

        <div className="m-sheet-foot">
          <Icon name="communities" size={15} />
          <span>Обсуждение создаётся внутри сообщества</span>
        </div>
      </div>
    </div>
  )
}
