// Мост к безопасному хранилищу ОС (Electron safeStorage → DPAPI/Keychain/kwallet).
//
// Через него уезжают приватный ключ переписки и админский ключ восстановления, поэтому
// главное правило здесь одно: НИКОГДА не возвращать исходный текст вместо шифртекста.
// Раньше оба обработчика при сбое отдавали plaintext, и он ложился в IndexedDB под видом
// зашифрованного блоба — снаружи такой блоб от настоящего не отличить, и человек считал
// ключ защищённым. Теперь сбой — это ошибка, а решение принимает вызывающий код: e2ee
// отказывается сохранять ключ без защиты, escrowStore тоже отказывается запоминать ключ.
//
// Логика вынесена из main.cjs отдельным модулем, чтобы её можно было прогнать тестом
// без запуска Electron: safeStorage приходит параметром.

// Префикс версии на зашифрованном блобе: смена схемы шифрования не должна читать
// чужие байты как свои. Записи БЕЗ префикса сделаны сборками до введения версии.
const SAFE_BLOB_PREFIX = 'v1:'

function safeEncrypt(safeStorage, plaintext) {
  if (typeof plaintext !== 'string') throw new Error('safeStorage: шифровать можно только строку')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('safeStorage: шифрование недоступно в этой системе')
  }
  return SAFE_BLOB_PREFIX + safeStorage.encryptString(plaintext).toString('base64')
}

function safeDecrypt(safeStorage, stored) {
  if (typeof stored !== 'string' || stored === '') throw new Error('safeStorage: пустой блоб')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('safeStorage: расшифровка недоступна в этой системе')
  }
  const versioned = stored.startsWith(SAFE_BLOB_PREFIX)
  const body = versioned ? stored.slice(SAFE_BLOB_PREFIX.length) : stored
  try {
    return safeStorage.decryptString(Buffer.from(body, 'base64'))
  } catch (error) {
    // Блоб с префиксом мы писали сами и точно шифровали: не читается — значит ошибка,
    // а не данные. Блоб БЕЗ префикса мог быть записан старой сборкой, которая при сбое
    // клала туда открытый текст; такие отдаём как есть, иначе обновление приложения
    // молча отобрало бы у человека сохранённый ключ.
    if (versioned) throw error
    return stored
  }
}

module.exports = { SAFE_BLOB_PREFIX, safeEncrypt, safeDecrypt }
