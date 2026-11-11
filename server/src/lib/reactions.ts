// Свод реакций для выдачи клиенту: строки «кто какой эмодзи поставил» → список
// { эмодзи, сколько всего, моя ли, кто поставил }. Одна реализация на личку, группы,
// форум и сокет — раньше их было четыре, и расхождение в любой из них давало бы разные
// счётчики у одного и того же сообщения в зависимости от того, каким путём оно пришло.

// Разрешённые реакции. Белый список, а не любой присланный символ: иначе клиент мог бы
// записать в реакцию произвольную строку. Один набор на личку и группы — в интерфейсе
// это одна и та же панель выбора.
export const REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🔥'])

export interface ReactionUser {
  id: string
  username: string
  displayName: string | null
  avatarUrl: string | null
}

export interface ReactionRow {
  emoji: string
  userId: string
  // Кто поставил и когда. Заполняется там, где клиент показывает аватарки реакторов
  // (личка и группы); форумные выборки шлют только emoji/userId, и тогда reactors пуст.
  user?: ReactionUser | null
  createdAt?: Date | string | null
}

export interface ReactionActor {
  id: string
  username: string
  displayName: string | null
  avatarUrl: string | null
  createdAt: string | null
}

export interface ReactionSummary {
  emoji: string
  count: number
  mine: boolean
  reactors: ReactionActor[]
}

// Порядок — по первому появлению эмодзи: клиент показывает реакции в том же порядке,
// в каком их начали ставить. Внутри эмодзи — по времени реакции (запросы сортируют
// по createdAt asc), так что аватарки не перескакивают между перерисовками.
export function summarizeReactions(rows: ReactionRow[], viewerId: string): ReactionSummary[] {
  const grouped = new Map<string, ReactionSummary>()
  for (const row of rows) {
    let current = grouped.get(row.emoji)
    if (!current) {
      current = { emoji: row.emoji, count: 0, mine: false, reactors: [] }
      grouped.set(row.emoji, current)
    }
    current.count += 1
    if (row.userId === viewerId) current.mine = true
    if (row.user) {
      current.reactors.push({
        id: row.user.id,
        username: row.user.username,
        displayName: row.user.displayName ?? null,
        avatarUrl: row.user.avatarUrl ?? null,
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null
      })
    }
  }
  return Array.from(grouped.values())
}
