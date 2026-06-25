// Активен ли бан у пользователя. Бан активен, если задан bannedAt и срок ещё не истёк
// (bannedUntil в будущем) либо он бессрочный (bannedUntil = null). Истёкший бан считаем снятым
// «лениво» — отдельная чистка не нужна.
export function banActive(u: { bannedAt: Date | null; bannedUntil: Date | null }): boolean {
  return !!u.bannedAt && (!u.bannedUntil || u.bannedUntil.getTime() > Date.now())
}

// Человекочитаемое сообщение о бане (для экрана входа и т.п.).
export function banMessage(u: { bannedUntil: Date | null; bannedReason: string | null }): string {
  const reason = u.bannedReason ? `: ${u.bannedReason}` : ''
  const until = u.bannedUntil
    ? ` до ${u.bannedUntil.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}`
    : ' (бессрочно)'
  return `Аккаунт заблокирован${until}${reason}`
}
