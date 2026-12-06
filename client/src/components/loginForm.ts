import { normalizeRecoveryCode } from '../lib/crypto/e2ee'

// Проверки форм экрана входа. Отдельным модулем от Login.tsx по двум причинам: файл с
// компонентом должен экспортировать только компонент (иначе ломается горячая
// перезагрузка), а эти правила — то, что обязано быть покрыто тестами: обе формы
// упираются в лимиты по IP, и каждая опечатка, доехавшая до сервера, тратит попытку.

// Зеркало серверных правил из server/src/lib/auth.ts (usernameError/passwordError).
// Держим их одинаковыми: расхождение либо пропустит заведомо плохую форму на сервер,
// либо запретит то, что сервер бы принял.
export function registerFormError(username: string, password: string): string | null {
  const u = username.trim()
  if (!u || !password) return 'Укажи имя и пароль'
  if (u.length < 3) return 'Имя — минимум 3 символа'
  if (u.length > 20) return 'Имя — максимум 20 символов'
  if (!/^[\p{L}\p{N}_.-]+$/u.test(u)) return 'Имя: только буквы, цифры и _ . - (без пробелов)'
  if (password.length < 10) return 'Пароль — минимум 10 символов'
  if (new TextEncoder().encode(password).length > 72) return 'Пароль слишком длинный (максимум 72 байта)'
  return null
}

// Вход с пустым полем. Правила пароля тут НЕ повторяем: у старых аккаунтов они могли
// быть другими, и судить о пароле при входе вправе только сервер. Ловим лишь пустоту —
// её чаще всего оставляет новичок, принявший форму входа за регистрацию.
export function loginFormError(username: string, password: string): string | null {
  const noName = !username.trim()
  if (noName && !password) return 'Укажите имя пользователя и пароль'
  if (noName) return 'Укажите имя пользователя'
  if (!password) return 'Укажите пароль'
  return null
}

// Проверка формы возврата доступа — единственной двери в аккаунт для забывшего пароль.
// Лимит там жёстче, чем у входа (5 попыток за 15 минут): подбирают не пароль, а ключ
// от всего аккаунта, поэтому ловим неполный код и расхождение паролей до отправки.
export function recoverFormError(
  username: string,
  code: string,
  newPassword: string,
  confirmation: string
): string | null {
  if (!username.trim()) return 'Укажите логин'
  // Код разбираем нормализатором: он прощает регистр, пробелы и пропущенные дефисы,
  // а пустой ответ означает, что символов не хватает.
  if (!normalizeRecoveryCode(code)) return 'Код восстановления аккаунта введён не полностью'
  if (newPassword.length < 10) return 'Новый пароль — минимум 10 символов'
  if (new TextEncoder().encode(newPassword).length > 72) return 'Новый пароль слишком длинный (максимум 72 байта)'
  if (newPassword !== confirmation) return 'Пароли не совпадают'
  return null
}
