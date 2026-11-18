import { useState } from 'react'
import PageShell from '../components/ui/PageShell'
import { Icon } from '../components/ui/Icon'
import { useAppData } from '../app/AppData'
import { useIsMobile } from '../hooks/useIsMobile'
import MobileMessages from './mobile/MobileMessages'
import MessagesSidebar from './MessagesSidebar'
import CreateGroupDmModal from './CreateGroupDmModal'
import './messages.css'

// Список диалогов живёт в постоянной левой колонке (MessagesSidebar) — он виден и
// здесь, и в открытом диалоге. Центру остаётся приглашение выбрать собеседника:
// дублировать тот же список ещё раз посреди экрана незачем.
function DesktopMessages() {
  const { conversations, groupDms, unreadDms, unreadSecretDms, unreadGroupDms } = useAppData()
  const [groupOpen, setGroupOpen] = useState(false)

  const total = conversations.length + groupDms.length
  const unread = conversations.filter((c) => (c.thread === 'secret' ? unreadSecretDms[c.user.id] : unreadDms[c.user.id])).length
    + Object.keys(unreadGroupDms).length

  return (
    <>
      <PageShell sidebar={<MessagesSidebar />} className="ms-list-shell" centerClassName="ms-center">
        <div className="ms-blank">
          <span className="ms-blank-ic">
            <Icon name="chat" size={34} />
          </span>
          {total > 0 ? (
            <>
              <h1>Выберите диалог</h1>
              <p>
                {unread > 0
                  ? `Слева ${total} ${dialogsWord(total)}, из них непрочитанных — ${unread}.`
                  : `Слева ${total} ${dialogsWord(total)}. Всё прочитано.`}
              </p>
            </>
          ) : (
            <>
              <h1>Здесь появятся ваши диалоги</h1>
              <p>Напишите другу или соберите групповую беседу — список будет слева.</p>
              <button type="button" className="ms-blank-btn" onClick={() => setGroupOpen(true)}>
                <Icon name="group" size={16} /> Создать групповой чат
              </button>
            </>
          )}
        </div>
      </PageShell>

      {groupOpen && <CreateGroupDmModal onClose={() => setGroupOpen(false)} />}
    </>
  )
}

function dialogsWord(n: number): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return 'диалог'
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return 'диалога'
  return 'диалогов'
}

// На узких экранах — отдельный мобильный список, иначе десктопный.
export default function MessagesPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileMessages /> : <DesktopMessages />
}
