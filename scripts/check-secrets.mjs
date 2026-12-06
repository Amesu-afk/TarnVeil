// Сканер секретов по отслеживаемым файлам HEAD: имена файлов классов,
// которые .gitignore не должен пропускать в репозиторий, и содержимое по
// высокоуверенным паттернам (приватные ключи, токены известных сервисов).
//
// Это не замена полноценному gitleaks, а страховка именно от класса ошибок
// «git add . унёс .env/ключ/дамп»: правила согласованы со списком в
// .gitignore. Находки печатаются как файл:строка + имя правила — сам секрет
// в лог CI не попадает. Бинарные файлы по расширению пропускаются.
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.avif',
  '.woff', '.woff2', '.ttf', '.otf',
  '.onnx', '.wasm', '.exe', '.dll', '.so', '.dylib',
  '.zip', '.gz', '.br', '.7z', '.tar',
  '.pdf', '.mp3', '.mp4', '.mov', '.webm'
])
const MAX_CONTENT_BYTES = 10 * 1024 * 1024

const NAME_RULES = [
  { name: 'env-file', test: (b) => /^\.env($|\.)/.test(b) && b !== '.env.example' },
  { name: 'key-material', test: (b) => /\.(pem|p12|pfx|jks|keystore)$/i.test(b) },
  { name: 'ssh-private-key', test: (b) => /^id_(rsa|ed25519|ecdsa|dsa)/.test(b) },
  { name: 'credentials-file', test: (b) => b === 'credentials.json' },
  { name: 'password-file', test: (b) => b.endsWith('.password') },
  { name: 'firebase-service-account', test: (b) => /^firebase-service-account.*\.json$/.test(b) || /firebase-adminsdk.*\.json$/.test(b) },
  { name: 'database-dump', test: (b) => /^db\.dump\./.test(b) || b.endsWith('.dump') }
]

const CONTENT_RULES = [
  { name: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{10,}/ },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{20,}/ },
  { name: 'slack-token', re: /\bxox[bpas]-[A-Za-z0-9-]{10,}/ }
]

const findings = []
for (const file of files) {
  const base = basename(file)
  for (const rule of NAME_RULES) {
    if (rule.test(base)) findings.push(`${file} [${rule.name}]`)
  }
  if (BINARY_EXTS.has(extname(file).toLowerCase())) continue
  let size
  try {
    size = statSync(file).size
  } catch {
    continue
  }
  if (size > MAX_CONTENT_BYTES) continue
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    for (const rule of CONTENT_RULES) {
      if (rule.re.test(lines[i])) findings.push(`${file}:${i + 1} [${rule.name}]`)
    }
  }
}

if (findings.length > 0) {
  console.error(`Найдено подозрений на секреты в отслеживаемых файлах (${findings.length}):`)
  for (const f of findings) console.error(`  ${f}`)
  process.exit(1)
}
console.log(`Секретов в отслеживаемых файлах не найдено (проверено файлов: ${files.length}).`)
