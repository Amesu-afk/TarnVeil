// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Сторож точек входа.
//
// Три действия на сервере зовут purgeDmConversation и стирают переписку у ОБОИХ
// участников без отката. Кнопок, которые к ним ведут, уже шесть на пяти экранах, и
// каждая новая — это шанс снова спросить «Удалить X из друзей?», умолчав о цене.
// Экранные тесты (pages/removeFriendConfirm.test.tsx) проверяют существующие кнопки,
// а этот ловит следующую, ещё не написанную: позвать необратимое действие можно
// только из файла, который спрашивает подтверждение общей формулировкой.
//
// Проверка идёт по исходникам намеренно: отрисовать DmPage (сокеты, сквозное
// шифрование, 2700 строк) ради одного window.confirm дороже, чем она стоит.

const srcRoot = fileURLToPath(new URL('..', import.meta.url))

// Модули, где эти вызовы и должны жить без подтверждения: слой сети, общий провайдер
// данных (AppData и вынесенные из него действия) и сам модуль подтверждений.
const definitions = ['lib/net/api.ts', 'app/AppData.tsx', 'app/appDataFriendActions.ts', 'lib/relationshipPrompts.ts']

// sites — известные на сегодня кнопки. Список нужен, чтобы сторож не «проходил»
// молча, если обход исходников однажды перестанет что-либо находить.
const rules = [
  {
    action: 'разрыв дружбы',
    call: /\bremoveFriend\(/,
    guard: 'confirmRemoveFriend',
    sites: [
      'components/ui/UserProfile.tsx',
      'hooks/useFriendActions.ts',
      'pages/DmPage.tsx',
      'pages/community/Members.tsx',
    ],
  },
  { action: 'блокировка', call: /\bblockUser\(/, guard: 'confirmBlockUser', sites: ['pages/DmPage.tsx'] },
  {
    action: 'удаление переписки',
    call: /\bdeleteDmConversation\(/,
    guard: 'confirmClearConversation',
    sites: ['pages/DmPage.tsx'],
  },
]

function sourceFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...sourceFiles(path))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.')) found.push(path)
  }
  return found
}

function callers(call: RegExp): { path: string; text: string }[] {
  return sourceFiles(srcRoot)
    .map((path) => ({ path: path.slice(srcRoot.length).split(sep).join('/'), text: readFileSync(path, 'utf8') }))
    .filter(({ path }) => !definitions.includes(path))
    .filter(({ text }) => call.test(text))
}

describe('необратимые действия спрашивают подтверждение', () => {
  it.each(rules)('$action вызывается только там, где есть $guard', ({ call, guard }) => {
    const offenders = callers(call)
      .filter(({ text }) => !text.includes(guard))
      .map(({ path }) => path)

    expect(offenders).toEqual([])
  })

  it.each(rules)('$action найдена там, где её кнопки и стоят', ({ call, sites }) => {
    expect(callers(call).map(({ path }) => path).sort()).toEqual(sites)
  })
})
