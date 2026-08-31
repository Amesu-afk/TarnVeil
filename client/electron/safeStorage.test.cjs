const assert = require('node:assert/strict')
const test = require('node:test')
const { SAFE_BLOB_PREFIX, safeEncrypt, safeDecrypt } = require('./safeStorage.cjs')

// Заглушка вместо электроновского safeStorage: «шифрование» — разворот байтов, этого
// достаточно, чтобы отличить шифртекст от исходной строки и подделать сбой.
function fakeStorage({ available = true, failEncrypt = false, failDecrypt = false } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text) => {
      if (failEncrypt) throw new Error('DPAPI недоступен')
      return Buffer.from(text, 'utf8').reverse()
    },
    decryptString: (buffer) => {
      if (failDecrypt) throw new Error('чужой профиль')
      return Buffer.from(buffer).reverse().toString('utf8')
    },
  }
}

test('шифрует с префиксом версии и читает обратно', () => {
  const storage = fakeStorage()
  const blob = safeEncrypt(storage, 'секретный ключ')
  assert.ok(blob.startsWith(SAFE_BLOB_PREFIX), 'блоб обязан нести версию')
  assert.ok(!blob.includes('секретный'), 'исходник не должен просвечивать в блобе')
  assert.equal(safeDecrypt(storage, blob), 'секретный ключ')
})

test('без шифрования ОС падает, а не отдаёт открытый текст', () => {
  const storage = fakeStorage({ available: false })
  assert.throws(() => safeEncrypt(storage, 'секретный ключ'), /недоступно/)
  assert.throws(() => safeDecrypt(storage, `${SAFE_BLOB_PREFIX}AAAA`), /недоступна/)
})

test('сбой шифрования пробрасывается наружу', () => {
  const storage = fakeStorage({ failEncrypt: true })
  assert.throws(() => safeEncrypt(storage, 'секретный ключ'), /DPAPI/)
})

test('нечитаемый блоб СВОЕЙ версии — ошибка, а не мусор под видом ключа', () => {
  const storage = fakeStorage({ failDecrypt: true })
  assert.throws(() => safeDecrypt(storage, `${SAFE_BLOB_PREFIX}AAAA`), /чужой профиль/)
})

test('запись старой сборки без префикса остаётся читаемой', () => {
  const storage = fakeStorage()
  // Так писала сборка до введения версии: голый base64 без префикса.
  const legacy = Buffer.from('секретный ключ', 'utf8').reverse().toString('base64')
  assert.equal(safeDecrypt(storage, legacy), 'секретный ключ')
})

test('старый plaintext-блоб не теряется при обновлении', () => {
  // Прежняя сборка при сбое клала в хранилище открытый текст. Отобрать его у человека
  // молча нельзя — читаем как есть, а перезапишется он уже нормальным блобом.
  const storage = fakeStorage({ failDecrypt: true })
  assert.equal(safeDecrypt(storage, 'открытый ключ из старой сборки'), 'открытый ключ из старой сборки')
})

test('пустое значение — ошибка', () => {
  const storage = fakeStorage()
  assert.throws(() => safeDecrypt(storage, ''), /пустой/)
  assert.throws(() => safeEncrypt(storage, undefined), /только строку/)
})
