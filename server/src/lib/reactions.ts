// Свод реакций для выдачи клиенту: строки «кто какой эмодзи поставил» → список
// { эмодзи, сколько всего, моя ли }. Одна реализация на личку, группы, форум и сокет —
// раньше их было четыре, и расхождение в любой из них давало бы разные счётчики
// у одного и того же сообщения в зависимости от того, каким путём оно пришло.

// Разрешённые реакции. Белый список, а не любой присланный символ: иначе клиент мог бы
// записать в реакцию произвольную строку. Один набор на личку и группы — в интерфейсе
// это одна и та же панель выбора.
export const REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🔥'])

export interface ReactionRow {
  emoji: string
  userId: string
}

export interface ReactionSummary {
  emoji: string
  count: number
  mine: boolean
}

// Порядок — по первому появлению эмодзи: клиент показывает реакции в том же порядке,
// в каком их начали ставить.
export function summarizeReactions(rows: ReactionRow[], viewerId: string): ReactionSummary[] {
  const grouped = new Map<string, ReactionSummary>()
  for (const row of rows) {
    const current = grouped.get(row.emoji)
    if (current) {
      current.count += 1
      if (row.userId === viewerId) current.mine = true
    } else {
      grouped.set(row.emoji, { emoji: row.emoji, count: 1, mine: row.userId === viewerId })
    }
  }
  return Array.from(grouped.values())
}
