// Наборы полей пользователя для Prisma-выборок. Их намеренно ТРИ, а не один:
// разница между ними — это решение о приватности, а не забытая унификация.
//
//  - userCardSelect          — то, что видно всем: как подписать сообщение или участника.
//  - userWithLastSeenSelect  — плюс «был(а) в сети»: только там, где показывается
//                              присутствие (списки диалогов, собеседник в личке).
//  - userWithPresenceSelect  — плюс кастомный статус: экран друзей.
//
// Не сводить к одному набору: единая константа добавила бы lastSeenAt и statusText
// в ответы эндпоинтов, которые их сегодня не возвращают, то есть протекли бы данные
// о присутствии там, где их не ждут.

export const userCardSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
} as const

export const userWithLastSeenSelect = {
  ...userCardSelect,
  lastSeenAt: true,
} as const

export const userWithPresenceSelect = {
  ...userWithLastSeenSelect,
  statusText: true,
} as const
