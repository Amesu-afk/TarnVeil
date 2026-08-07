// Сохранил ли человек код восстановления, который ему показали при входе.
//
// Сервер об этом знать не может: у него лежит только обёртка ключа, и она появляется
// одинаково — и когда код бережно записали, и когда прожали «Я сохранил код» не глядя.
// А код показывается ровно один раз, так что второй попытки не будет: забытый пароль
// плюс несохранённый код = переписка открывается только через администратора.
//
// Отметка ЛОКАЛЬНАЯ и намеренно трёхзначная:
//   'saved'   — на этом устройстве код показали и его скачали или скопировали;
//   'skipped' — показали, а человек прошёл мимо;
//   null      — на этом устройстве код не показывали (например, вход с другого).
//
// Разница между 'skipped' и null принципиальна. Напоминание ведёт к выпуску НОВОГО
// кода, а новый обесценивает прежний. Поэтому подталкивать можно только того, про кого
// точно известно, что он прошёл мимо: у второго устройства сведений нет, и промолчать
// там безопаснее, чем уговорить человека выбросить уже сохранённый код.

const PREFIX = 'tarnveil.recoveryCode.'

export type RecoveryCodeState = 'saved' | 'skipped' | null

function key(userId: string): string {
  return `${PREFIX}${userId}`
}

export function markRecoveryCodeShown(userId: string): void {
  // Не затираем уже проставленное 'saved': модалку можно открыть повторно только при
  // выпуске нового кода, а там вызывающий сам поставит отметку заново.
  try {
    if (localStorage.getItem(key(userId)) === 'saved') return
    localStorage.setItem(key(userId), 'skipped')
  } catch {
    /* приватный режим или переполненное хранилище — напоминания просто не будет */
  }
}

export function markRecoveryCodeSaved(userId: string): void {
  try {
    localStorage.setItem(key(userId), 'saved')
  } catch {
    /* см. выше */
  }
}

export function recoveryCodeState(userId: string): RecoveryCodeState {
  try {
    const value = localStorage.getItem(key(userId))
    return value === 'saved' || value === 'skipped' ? value : null
  } catch {
    return null
  }
}
