import crypto from 'node:crypto'

// Прозрачное шифрование текста личных сообщений «в покое» (at-rest).
//
// Зачем: в БД (SQLite на VPS) content лички раньше лежал открытым текстом — любой с
// доступом к серверу или к утёкшему бэкапу мог всё прочитать. Теперь сервер шифрует текст
// перед записью и расшифровывает при чтении. Это НЕ сквозное шифрование (E2EE): ключ есть
// у сервера, поэтому защищает от кражи БД/бэкапа, но не от компрометации самого сервера.
//
// Формат хранения content: "enc:v1:" + base64(iv | tag | ciphertext).
// Алгоритм AES-256-GCM со случайным 12-байтовым IV на каждое сообщение (GCM ещё и проверяет
// целостность через 16-байтовый тег — подменённый шифротекст не расшифруется).
//
// Обратная совместимость: старые сообщения без префикса читаются как открытый текст.
// Если ключ DM_ENC_KEY не задан — шифрование выключено (как push без ключей): новые
// сообщения хранятся открытым текстом, уже зашифрованные показываются плейсхолдером.

const PREFIX = 'enc:v1:'
const ALGO = 'aes-256-gcm'
const IV_LEN = 12 // рекомендуемая длина nonce для GCM
const TAG_LEN = 16 // длина GCM authentication tag

// Ключ берём из env DM_ENC_KEY. Любой секрет-строку растягиваем в стабильные 32 байта через
// scrypt (один раз при старте) — поэтому в .env можно положить просто длинную случайную строку.
function deriveKey(): Buffer | null {
  const secret = process.env.DM_ENC_KEY
  if (!secret) {
    // Как и JWT_SECRET (см. lib/auth.ts) — в production молчаливое отключение шифрования
    // недопустимо: сервер бы тихо начал писать личку открытым текстом. Падаем на старте.
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: DM_ENC_KEY не задан в production — задайте его в server/.env')
    }
    console.warn('🔓 Шифрование лички выключено (DM_ENC_KEY не задан) — сообщения хранятся открытым текстом')
    return null
  }
  // Короткий секрет перебирается офлайн по украденному бэкапу БД: в production
  // требуем минимум 32 байта, как для JWT_SECRET и секретов TarnMedia.
  if (process.env.NODE_ENV === 'production' && Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('FATAL: DM_ENC_KEY короче 32 байт в production — задайте длинный случайный секрет')
  }
  // Фиксированная «соль» — чтобы из одного секрета всегда получался один и тот же ключ
  // (иначе не расшифровать ранее сохранённое). Секрет должен быть длинным и случайным.
  return crypto.scryptSync(secret, 'voxgrid-dm-at-rest-v1', 32)
}

const KEY = deriveKey()

if (KEY) console.log('🔒 Шифрование лички включено (AES-256-GCM)')

export function dmEncryptionEnabled(): boolean {
  return KEY !== null
}

// Зашифровать текст для хранения в БД. Пустую строку не трогаем — личка бывает «только
// вложение» (content = ''), шифровать там нечего.
export function encryptDM(plaintext: string): string {
  if (!KEY || plaintext === '') return plaintext
  const iv = crypto.randomBytes(IV_LEN)
  const cipher = crypto.createCipheriv(ALGO, KEY, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64')
}

// Расшифровать прочитанное из БД. Без префикса — это старый открытый текст, отдаём как есть.
// Любая ошибка (нет ключа / битые или подменённые данные) НЕ роняет чтение — возвращаем
// плейсхолдер, чтобы остальная переписка всё равно загрузилась.
export function decryptDM(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored // старый открытый текст
  if (!KEY) return '🔒 [зашифровано]'
  try {
    const raw = Buffer.from(stored.slice(PREFIX.length), 'base64')
    const iv = raw.subarray(0, IV_LEN)
    const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN)
    const ct = raw.subarray(IV_LEN + TAG_LEN)
    const decipher = crypto.createDecipheriv(ALGO, KEY, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    return '🔒 [не удалось расшифровать]'
  }
}
