// Потоки личной переписки. Обычный чат — облачный: сервер шифрует содержимое
// at-rest (DM_ENC_KEY) и может строить превью ссылок. Секретный чат — только
// сквозное шифрование (e2e:), сервер не должен видеть ни текста, ни URL, поэтому
// превью для него не запрашиваются, а push уходит без содержимого.
export type DmThread = 'main' | 'secret'

export function isDmThread(value: unknown): value is DmThread {
  return value === 'main' || value === 'secret'
}

// Старые клиенты не присылают поток вовсе — для них это обычный чат.
export function parseDmThread(value: unknown): DmThread {
  return value === 'secret' ? 'secret' : 'main'
}

// ReadState различает потоки видом записи, чтобы один и тот же refId (id
// собеседника) не смешивал непрочитанное обычного и секретного чата.
export function readKindForThread(thread: DmThread): 'dm' | 'dm_secret' {
  return thread === 'secret' ? 'dm_secret' : 'dm'
}
