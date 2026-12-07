// Статическая проверка CSS-токенов: каждый var(--x) БЕЗ фолбэка должен быть
// где-то объявлен (CSS) или выставляться из кода (inline style/JS). Иначе
// свойство молча не применится — именно так жили --text-base, --red и --bg.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const srcRoot = fileURLToPath(new URL('../client/src/', import.meta.url))

// Свойства, которые код выставляет динамически (анимации голосовых сообщений,
// позиции элементов интерфейса): статически они не объявляются.
const RUNTIME = [/^--piece-/, /^--sub-/, /^--chat-arrow-x$/, /^--sp-fscale$/, /^--sp-actor-scale$/]

const files = []
;(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (/\.(css|ts|tsx)$/.test(entry.name)) files.push(path)
  }
})(srcRoot)

const defined = new Set()
const cssFiles = []
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (file.endsWith('.css')) cssFiles.push(file)
  // Объявления из CSS и из объектов стиля в TS/TSX ('--x': value).
  for (const match of text.matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1])
}

const problems = []
for (const file of cssFiles) {
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, index) => {
    for (const match of line.matchAll(/var\(\s*(--[\w-]+)\s*([^)]*)\)/g)) {
      const name = match[1]
      const fallback = match[2].trim()
      if (fallback || defined.has(name) || RUNTIME.some((pattern) => pattern.test(name))) continue
      problems.push(`${relative(srcRoot, file)}:${index + 1}  ${name}`)
    }
  })
}

if (problems.length > 0) {
  console.error('Необъявленные CSS-токены без фолбэка:')
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`CSS-токены: все var(--…) без фолбэка объявлены (файлов: ${cssFiles.length})`)
