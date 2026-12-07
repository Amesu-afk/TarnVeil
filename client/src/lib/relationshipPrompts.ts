// Подтверждения действий, которые безвозвратно стирают переписку.
//
// Разрыв дружбы, блокировка и «удалить переписку» на сервере делают одно и то же —
// purgeDmConversation стирает сообщения В ОБЕ СТОРОНЫ (server/src/lib/dmCleanup.ts).
// То есть нажимает один, а историю теряют оба, и восстановить её нечем.
//
// Тексты живут здесь, а не по месту вызова, потому что разъехались именно так:
// в переписке предупреждение об удалении «у обоих» было, а в списке друзей, в
// карточке профиля и в участниках сообщества те же кнопки спрашивали просто
// «Удалить X из друзей?» — человек соглашался, не зная, что стирает чужую историю.
// Один источник текста не даёт этому повториться при следующей кнопке.
//
// Каждый текст — ОДИН шаблонный литерал целиком, а не склейка из общего хвоста:
// английский каталог (i18n/en.generated.json) собирается по литералам из исходников
// и подставляется по всей строке с {0} вместо имени. Склеенная во время работы
// фраза в каталог не попадёт и у англоязычного читателя останется русской.

import { confirmDialog } from '../components/ui/Dialogs'

export function removeFriendPrompt(name: string): string {
  return `Удалить ${name} из друзей? Вся переписка будет стёрта безвозвратно — и у вас, и у собеседника.`
}

export function clearConversationPrompt(name: string, secret = false): string {
  return secret
    ? `Удалить секретную переписку с ${name}? Она будет стёрта безвозвратно — и у вас, и у собеседника. Обычный чат останется.`
    : `Удалить обычную переписку с ${name}? Она будет стёрта безвозвратно — и у вас, и у собеседника. Секретный чат останется.`
}

export function blockUserPrompt(name: string): string {
  return `Заблокировать ${name}? Сообщения и звонки от этого человека перестанут приходить, дружба разорвётся, а вся переписка будет стёрта безвозвратно — и у вас, и у собеседника.`
}

// Обёртки над общим диалогом: у места вызова не должно быть выбора, спрашивать или нет.
export function confirmRemoveFriend(name: string): Promise<boolean> {
  return confirmDialog({ title: 'Удалить из друзей?', message: removeFriendPrompt(name), confirmLabel: 'Удалить', danger: true })
}

export function confirmClearConversation(name: string, secret = false): Promise<boolean> {
  return confirmDialog({ title: 'Удалить переписку?', message: clearConversationPrompt(name, secret), confirmLabel: 'Удалить', danger: true })
}

export function confirmBlockUser(name: string): Promise<boolean> {
  return confirmDialog({ title: 'Заблокировать пользователя?', message: blockUserPrompt(name), confirmLabel: 'Заблокировать', danger: true })
}
