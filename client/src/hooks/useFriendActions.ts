import { useState, type FormEvent } from 'react'
import { useAppData, type FriendActionResult, type PersonUser } from '../app/AppData'
import { confirmRemoveFriend } from '../lib/relationshipPrompts'

// Общая логика действий с друзьями для десктопного и мобильного экранов:
// форма добавления по логину, busy/error у заявок и удаление друга. Раньше
// обе копии жили в FriendsPage и MobileFriends и расходились при правках.
export function useFriendActions({ onRemoved }: { onRemoved?: () => void } = {}) {
  const data = useAppData()
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Busy на строку и видимая ошибка вместо молчаливого провала.
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  function openAdd() {
    setAddMsg(null)
    setAddName('')
    setAddOpen(true)
  }

  async function handleAdd(event: FormEvent) {
    event.preventDefault()
    if (!addName.trim()) return
    const result = await data.addFriend(addName)
    setAddMsg({ ok: result.ok, text: result.message })
    if (result.ok) setAddName('')
  }

  async function runAction(id: string, action: () => Promise<FriendActionResult>): Promise<boolean> {
    if (actionBusy) return false
    setActionBusy(id)
    setActionError('')
    const result = await action()
    setActionBusy(null)
    if (!result.ok) setActionError(result.message ?? 'Не удалось выполнить действие')
    return result.ok
  }

  async function handleRemove(friend: PersonUser) {
    if (!(await confirmRemoveFriend(data.nameOf(friend)))) return
    if (await runAction(friend.id, () => data.removeFriend(friend.id))) onRemoved?.()
  }

  return {
    addOpen,
    setAddOpen,
    addName,
    setAddName,
    addMsg,
    openAdd,
    handleAdd,
    actionBusy,
    actionError,
    runAction,
    handleRemove
  }
}
