import { describe, expect, it, vi } from 'vitest'
import { api } from './api'
import {
  decryptFile,
  encryptFile,
  generateRecoveryCode,
  isEncrypted,
  normalizeRecoveryCode,
  prepareRewrapForNewPassword,
  publicKeyMatchesPrivate,
  rewrapEscrowedKey,
  safetyCodeFor,
  sealToEscrow,
  unwrapPriv
} from './e2ee'

// Единственная зависимость e2ee от сети — «мои ключи». Подменяем её, чтобы проверить
// решение о судьбе пары; всё остальное в модуле — чистая криптография.
vi.mock('./api', () => ({ api: { keysMe: vi.fn() } }))

// Покрыто ровно то, что самодостаточно: шифрование вложений личных сообщений
// (ключ отдаётся и принимается напрямую) и предикат уже зашифрованной строки.
// Остальной e2ee завязан на сеть, indexedDB и Tauri — ему нужна отдельная обвязка.

// Uint8Array<ArrayBuffer>, а не просто Uint8Array: под BlobPart не подходит
// вариант с ArrayBufferLike, куда TypeScript включает и SharedArrayBuffer.
const fileOf = (bytes: Uint8Array<ArrayBuffer>, type = 'image/png') =>
  new File([bytes], 'attachment.bin', { type })

describe('соответствие пары E2EE-ключей', () => {
  it('узнаёт публичный ключ, соответствующий сохранённому приватному ключу', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    )
    const otherPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    )
    const publicKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64')
    const otherPublicKey = Buffer.from(await crypto.subtle.exportKey('spki', otherPair.publicKey)).toString('base64')

    await expect(publicKeyMatchesPrivate(pair.privateKey, publicKey)).resolves.toBe(true)
    await expect(publicKeyMatchesPrivate(pair.privateKey, otherPublicKey)).resolves.toBe(false)
  })
})

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())

const IV_BYTES = 12
const GCM_TAG_BYTES = 16

describe('шифрование вложений', () => {
  it('расшифровывает обратно ровно то, что зашифровали', async () => {
    const plaintext = crypto.getRandomValues(new Uint8Array(2048))
    const { blob, keyB64 } = await encryptFile(fileOf(plaintext))
    const restored = await decryptFile(await blob.arrayBuffer(), keyB64, 'image/png')

    expect(await bytesOf(restored)).toEqual(plaintext)
    expect(restored.type).toBe('image/png')
  })

  it('переживает пустой файл', async () => {
    const { blob, keyB64 } = await encryptFile(fileOf(new Uint8Array(0)))
    const restored = await decryptFile(await blob.arrayBuffer(), keyB64, 'application/octet-stream')
    expect(restored.size).toBe(0)
  })

  it('кладёт IV в начало, а сам шифротекст не содержит открытых данных', async () => {
    const plaintext = new Uint8Array(64).fill(0x41) // «AAAA…» — заметно, если утечёт как есть
    const { blob } = await encryptFile(fileOf(plaintext))
    const out = await bytesOf(blob)

    expect(out.byteLength).toBe(IV_BYTES + plaintext.byteLength + GCM_TAG_BYTES)
    expect(out.subarray(IV_BYTES)).not.toEqual(plaintext)
  })

  it('никогда не повторяет IV и шифротекст для одного и того же файла', async () => {
    const plaintext = new Uint8Array(32).fill(7)
    const first = await encryptFile(fileOf(plaintext))
    const second = await encryptFile(fileOf(plaintext))

    const a = await bytesOf(first.blob)
    const b = await bytesOf(second.blob)

    expect(a.subarray(0, IV_BYTES)).not.toEqual(b.subarray(0, IV_BYTES))
    expect(a).not.toEqual(b)
    expect(first.keyB64).not.toBe(second.keyB64)
  })

  it('отвергает чужой ключ, а не отдаёт мусор', async () => {
    const { blob } = await encryptFile(fileOf(new Uint8Array(16).fill(1)))
    const foreign = await encryptFile(fileOf(new Uint8Array(16).fill(2)))

    await expect(decryptFile(await blob.arrayBuffer(), foreign.keyB64, 'image/png')).rejects.toThrow()
  })

  it('отвергает подделанный шифротекст (проверка целостности GCM)', async () => {
    const { blob, keyB64 } = await encryptFile(fileOf(new Uint8Array(64).fill(3)))
    const tampered = await bytesOf(blob)
    tampered[tampered.length - 1] ^= 0xff // портим тег аутентификации

    await expect(decryptFile(tampered.buffer as ArrayBuffer, keyB64, 'image/png')).rejects.toThrow()
  })
})

describe('isEncrypted', () => {
  it('узнаёт сохранённый шифротекст по префиксу формата', () => {
    expect(isEncrypted('e2e:v1:AAAA')).toBe(true)
  })

  it('не принимает обычный текст за шифротекст', () => {
    expect(isEncrypted('привет')).toBe(false)
    expect(isEncrypted('')).toBe(false)
    expect(isEncrypted('текст про e2e:v1: внутри')).toBe(false)
  })

  // Признак привязан к версии формата: чужая версия НЕ должна считаться
  // расшифровываемой текущим кодом, иначе её попробуют разобрать как v1.
  it('не признаёт другую версию формата', () => {
    expect(isEncrypted('e2e:v2:AAAA')).toBe(false)
  })
})

describe('код безопасности пары', () => {
  const PUB_A = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaGVsbG8td29ybGQtYQ=='
  const PUB_B = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaGVsbG8td29ybGQtYg=='

  it('одинаков у обеих сторон — порядок ключей не важен', async () => {
    expect(await safetyCodeFor(PUB_A, PUB_B)).toBe(await safetyCodeFor(PUB_B, PUB_A))
  })

  it('шесть групп по пять цифр', async () => {
    expect(await safetyCodeFor(PUB_A, PUB_B)).toMatch(/^\d{5}( \d{5}){5}$/)
  })

  it('смена ключа собеседника меняет код — иначе сверка ничего не значила бы', async () => {
    const other = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaGVsbG8td29ybGQtYw=='
    expect(await safetyCodeFor(PUB_A, PUB_B)).not.toBe(await safetyCodeFor(PUB_A, other))
  })

  it('устойчив между вызовами (можно сверять в разное время)', async () => {
    expect(await safetyCodeFor(PUB_A, PUB_B)).toBe(await safetyCodeFor(PUB_A, PUB_B))
  })
})

// Главный сценарий восстановления: человек не помнит ни пароля, ни кода, заходит с
// чистого устройства. Работает это только если эскроу-копия открывается офлайн-ключом
// администратора и перешифровывается временным паролём в ТОТ ЖЕ САМЫЙ приватный ключ —
// иначе прежняя переписка не расшифруется. Проверяем полный круг.
describe('восстановление ключа администратором (эскроу)', () => {
  const genPair = () =>
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
  const spki = async (key: CryptoKey) =>
    Buffer.from(await crypto.subtle.exportKey('spki', key)).toString('base64')
  const pkcs8 = async (key: CryptoKey) =>
    Buffer.from(await crypto.subtle.exportKey('pkcs8', key)).toString('base64')

  it('возвращает ровно тот же приватный ключ, закрытый временным паролем', async () => {
    const escrow = await genPair()
    const user = await genPair()
    const userPub = await spki(user.publicKey)

    const sealed = await sealToEscrow(user.privateKey, await spki(escrow.publicKey))
    const rewrapped = await rewrapEscrowedKey(await pkcs8(escrow.privateKey), sealed, 'Temporary-reset-42!')

    // Клиент пользователя откроет это обычным путём входа — той же функцией.
    const restored = await unwrapPriv(rewrapped, 'Temporary-reset-42!')
    await expect(publicKeyMatchesPrivate(restored, userPub)).resolves.toBe(true)
  })

  it('чужой ключ восстановления копию не открывает', async () => {
    const escrow = await genPair()
    const stranger = await genPair()
    const user = await genPair()
    const sealed = await sealToEscrow(user.privateKey, await spki(escrow.publicKey))

    await expect(
      rewrapEscrowedKey(await pkcs8(stranger.privateKey), sealed, 'Temporary-reset-42!')
    ).rejects.toThrow(/не подходит/)
  })

  it('повреждённая копия не принимается', async () => {
    const escrow = await genPair()
    await expect(
      rewrapEscrowedKey(await pkcs8(escrow.privateKey), Buffer.from('слишком коротко').toString('base64'), 'x')
    ).rejects.toThrow(/повреждена/)
  })
})

describe('код восстановления', () => {
  it('имеет форму из пяти групп по пять символов без двойников', () => {
    const code = generateRecoveryCode()
    expect(code).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){4}$/)
    expect(code).not.toMatch(/[01lio]/)
  })

  it('каждый раз новый', () => {
    const codes = new Set(Array.from({ length: 20 }, () => generateRecoveryCode()))
    expect(codes.size).toBe(20)
  })

  it('прощает регистр, пробелы и пропущенные дефисы', () => {
    const code = generateRecoveryCode()
    const mangled = code.replace(/-/g, ' ').toUpperCase()
    expect(normalizeRecoveryCode(mangled)).toBe(code)
    expect(normalizeRecoveryCode(code.replace(/-/g, ''))).toBe(code)
  })

  it('не принимает код неполной длины', () => {
    expect(normalizeRecoveryCode('abcde-fghij')).toBe('')
  })
})

// В среде тестов (как и в браузере, где ключ не поднялся) приватного ключа на устройстве
// нет — остаётся только создать новую пару. Для уже опубликованной пары это обрывает связь
// со всей прежней перепиской, поэтому по умолчанию такой обмен обязан быть отказом:
// молча ротировать ключ при обычной смене пароля нельзя, согласие даёт только
// восстановление доступа (ForcedPasswordChange с allowNewKeyPair).
describe('перешифровка приватного ключа под новый пароль', () => {
  const PUB = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaGVsbG8td29ybGQtYQ=='

  it('без явного согласия не подменяет уже опубликованную пару', async () => {
    vi.mocked(api.keysMe).mockResolvedValue({ pubKey: PUB, encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' })
    await expect(prepareRewrapForNewPassword('my-new-password')).rejects.toThrow(
      /Не удалось открыть ключ шифрования/
    )
  })

  it('не подменяет пару и при половинчатом состоянии ключей на сервере', async () => {
    vi.mocked(api.keysMe).mockResolvedValue({ pubKey: null, encPrivKey: 'ZW5jcnlwdGVkLXByaXY=' })
    await expect(prepareRewrapForNewPassword('my-new-password')).rejects.toThrow(
      /Не удалось открыть ключ шифрования/
    )
  })
})
