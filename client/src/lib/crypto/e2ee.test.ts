import { describe, expect, it, vi } from 'vitest'
import { api } from '../net/api'
import {
  decryptFile,
  encryptFile,
  deriveRecoveryVerifier,
  extractRecoveryCode,
  generateRecoveryCode,
  isEncrypted,
  issueRecoveryFromEscrow,
  normalizeRecoveryCode,
  openSecretMasterKey,
  recoveryCodeFileContents,
  prepareRewrapForNewPassword,
  publicKeyMatchesPrivate,
  readSealedRecoveryCode,
  retiredKeyCount,
  rewrapEscrowedKey,
  sealMasterKeyToEscrow,
  sealTextToEscrow,
  unwrapMasterKey,
  unwrapPrivWithMaster,
  wrapMasterKey,
  wrapPrivWithMaster,
  unlockRetiredKeys,
  wrapPriv,
  safetyCodeFor,
  sealSecretMasterKey,
  sealToEscrow,
  unwrapPriv
} from './e2ee'

// Единственная зависимость e2ee от сети — «мои ключи». Подменяем её, чтобы проверить
// решение о судьбе пары; всё остальное в модуле — чистая криптография.
vi.mock('../net/api', () => ({ api: { keysMe: vi.fn(), keysRetired: vi.fn(), keysOf: vi.fn() } }))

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

  // v2 — официальный формат с привязкой ключа (fp + AAD): обе версии считаются
  // шифротекстом, а вот неизвестная версия — нет, чтобы неtrying разобрать её как v1.
  it('признаёт v1 и v2 и отвергает неизвестную версию', () => {
    expect(isEncrypted('e2e:v2:AAAA')).toBe(true)
    expect(isEncrypted('e2e:v3:AAAA')).toBe(false)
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

  // Второй путь администратора: не перешифровать ключ временным паролём в узком окне
  // после сброса, а выдать самостоятельный код. Круг тот же и должен сходиться так же:
  // выданный код обязан открыть ИМЕННО ТОТ приватный ключ, которым зашифрована история.
  it('выданный из копии код открывает тот же самый ключ переписки', async () => {
    const escrow = await genPair()
    const user = await genPair()
    const userPub = await spki(user.publicKey)

    const sealed = await sealToEscrow(user.privateKey, await spki(escrow.publicKey))
    const issued = await issueRecoveryFromEscrow(await pkcs8(escrow.privateKey), sealed)

    expect(normalizeRecoveryCode(issued.code)).toBe(issued.code)
    const restored = await unwrapPriv(issued.recoveryEncPrivKey, issued.code)
    await expect(publicKeyMatchesPrivate(restored, userPub)).resolves.toBe(true)
  })

  // Заранее выпущенный код лежит на сервере запечатанным на ключ администратора:
  // показать его в админке можно мгновенно, но только имея офлайн-файл. В открытом
  // виде код на сервере не появляется никогда — иначе дамп базы открыл бы всё разом.
  it('заранее выпущенный код читается ключом администратора и открывает переписку', async () => {
    const escrow = await genPair()
    const user = await genPair()
    const code = generateRecoveryCode()

    const sealedCode = await sealTextToEscrow(code, await spki(escrow.publicKey))
    const wrapped = await wrapPriv(user.privateKey, code)

    // Администратор достаёт код своим ключом…
    const read = await readSealedRecoveryCode(await pkcs8(escrow.privateKey), sealedCode)
    expect(read).toBe(code)
    // …и этот же код открывает приватный ключ пользователя.
    const restored = await unwrapPriv(wrapped, read)
    await expect(publicKeyMatchesPrivate(restored, await spki(user.publicKey))).resolves.toBe(true)
  })

  it('чужой ключ администратора запечатанный код не открывает', async () => {
    const escrow = await genPair()
    const stranger = await genPair()
    const sealed = await sealTextToEscrow(generateRecoveryCode(), await spki(escrow.publicKey))
    await expect(readSealedRecoveryCode(await pkcs8(stranger.privateKey), sealed)).rejects.toThrow(
      /не подходит/
    )
  })

  // Ради этого и заведены отставные ключи: даже если пару сменили и текущий ключ
  // старую переписку не открывает, поднятая отставная пара возвращает её целиком.
  it('поднимает отставную пару по старому секрету и сверяет её с открытым ключом', async () => {
    const retired = await genPair()
    const retiredPub = await spki(retired.publicKey)
    const wrapped = await wrapPriv(retired.privateKey, 'stary-parol-42')

    vi.mocked(api.keysRetired).mockResolvedValue({
      retired: [
        {
          id: 'r1',
          pubKey: retiredPub,
          encPrivKey: wrapped,
          recoveryEncPrivKey: null,
          adminRecoveryEncPrivKey: null,
          retiredAt: '2026-07-29T00:00:00.000Z'
        }
      ]
    })

    await expect(unlockRetiredKeys('ne-tot-parol')).resolves.toBe(0)
    await expect(unlockRetiredKeys('stary-parol-42')).resolves.toBe(1)
    expect(retiredKeyCount()).toBe(1)
    // Повторная разблокировка той же пары ничего не добавляет.
    await expect(unlockRetiredKeys('stary-parol-42')).resolves.toBe(0)
  })

  it('не принимает обёртку, не соответствующую заявленному открытому ключу', async () => {
    const retired = await genPair()
    const stranger = await genPair()
    vi.mocked(api.keysRetired).mockResolvedValue({
      retired: [
        {
          id: 'r2',
          // Открытый ключ чужой — такую запись поднимать нельзя, она откроет не ту переписку.
          pubKey: await spki(stranger.publicKey),
          encPrivKey: await wrapPriv(retired.privateKey, 'stary-parol-42'),
          recoveryEncPrivKey: null,
          adminRecoveryEncPrivKey: null,
          retiredAt: '2026-07-29T00:00:00.000Z'
        }
      ]
    })
    await expect(unlockRetiredKeys('stary-parol-42')).resolves.toBe(0)
  })

  it('каждая выдача даёт новый код, прежний к новой обёртке не подходит', async () => {
    const escrow = await genPair()
    const user = await genPair()
    const escrowPriv = await pkcs8(escrow.privateKey)
    const sealed = await sealToEscrow(user.privateKey, await spki(escrow.publicKey))

    const first = await issueRecoveryFromEscrow(escrowPriv, sealed)
    const second = await issueRecoveryFromEscrow(escrowPriv, sealed)

    expect(second.code).not.toBe(first.code)
    await expect(unwrapPriv(second.recoveryEncPrivKey, first.code)).rejects.toThrow()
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

  // Файл человек сохраняет, а не переписывает, — значит принимать надо именно файл,
  // вместе со всем пояснительным текстом внутри.
  it('достаёт код из сохранённого файла с пояснениями', () => {
    const code = generateRecoveryCode()
    const file = recoveryCodeFileContents(code, 'alice')
    expect(file).toContain(code)
    expect(extractRecoveryCode(file)).toBe(code)
  })

  it('достаёт код, даже если человек оставил в файле только строку с кодом', () => {
    const code = generateRecoveryCode()
    expect(extractRecoveryCode(`  ${code.toUpperCase()}\r\n`)).toBe(code)
  })

  it('не выдумывает код там, где его нет', () => {
    expect(extractRecoveryCode('Просто заметка без всякого кода')).toBe('')
  })
})

// Смысл индирекции: пароль оборачивает Master Key, а не данные. Значит смена пароля
// обязана менять ровно одну обёртку — ключ переписки и открытый ключ остаются теми же,
// и историю нечем осиротить.
describe('Master Key', () => {
  const genPair = () =>
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
  const spki = async (key: CryptoKey) =>
    Buffer.from(await crypto.subtle.exportKey('spki', key)).toString('base64')

  it('открывается любой из обёрток и достаёт тот же ключ переписки', async () => {
    const user = await genPair()
    const userPub = await spki(user.publicKey)
    const umk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])

    const mkEncPriv = await wrapPrivWithMaster(user.privateKey, umk)
    const byPassword = await wrapMasterKey(umk, 'perviy-parol-42')
    const byCode = await wrapMasterKey(umk, 'k7mfp-2xqva-9hbnr-3ewzt-8cdju')

    for (const [blob, secret] of [
      [byPassword, 'perviy-parol-42'],
      [byCode, 'k7mfp-2xqva-9hbnr-3ewzt-8cdju']
    ] as const) {
      const opened = await unwrapMasterKey(blob, secret)
      const priv = await unwrapPrivWithMaster(mkEncPriv, opened)
      await expect(publicKeyMatchesPrivate(priv, userPub)).resolves.toBe(true)
    }
  })

  it('смена пароля меняет только обёртку: ключ переписки не перешифровывается', async () => {
    const user = await genPair()
    const umk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
    const mkEncPriv = await wrapPrivWithMaster(user.privateKey, umk)

    const opened = await unwrapMasterKey(await wrapMasterKey(umk, 'stary'), 'stary')
    const rewrapped = await wrapMasterKey(opened, 'novy')

    // Тот же самый шифротекст ключа переписки открывается новой обёрткой.
    const priv = await unwrapPrivWithMaster(mkEncPriv, await unwrapMasterKey(rewrapped, 'novy'))
    await expect(publicKeyMatchesPrivate(priv, await spki(user.publicKey))).resolves.toBe(true)
    // И прежним паролём новая обёртка не открывается.
    await expect(unwrapMasterKey(rewrapped, 'stary')).rejects.toThrow()
  })

  it('запечатанный на ключ администратора Master Key открывается только им', async () => {
    const escrow = await genPair()
    const stranger = await genPair()
    const umk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
    const pkcs8 = async (k: CryptoKey) => Buffer.from(await crypto.subtle.exportKey('pkcs8', k)).toString('base64')

    const sealed = await sealMasterKeyToEscrow(umk, await spki(escrow.publicKey))
    await expect(rewrapEscrowedKey(await pkcs8(stranger.privateKey), sealed, 'x')).rejects.toThrow(/не подходит/)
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

// Отпечаток кода восстановления. Им сервер пускает в аккаунт забывшего пароль
// (/auth/recover), поэтому важны два его свойства: он воспроизводим по коду и он НЕ
// является ключом ни от одной обёртки — иначе утечка базы с отпечатками открыла бы
// переписку всех разом.
describe('отпечаток кода восстановления', () => {
  const code = 'abcde-fghij-kmnpq-rstuv-wxyz2'

  it('воспроизводится по одному и тому же коду', async () => {
    expect(await deriveRecoveryVerifier(code)).toBe(await deriveRecoveryVerifier(code))
  })

  it('прощает ввод так же, как остальная работа с кодом', async () => {
    const canonical = await deriveRecoveryVerifier(code)
    expect(await deriveRecoveryVerifier('ABCDE FGHIJ KMNPQ RSTUV WXYZ2')).toBe(canonical)
    expect(await deriveRecoveryVerifier('abcdefghijkmnpqrstuvwxyz2')).toBe(canonical)
  })

  it('у разных кодов разный', async () => {
    expect(await deriveRecoveryVerifier(code)).not.toBe(
      await deriveRecoveryVerifier('abcde-fghij-kmnpq-rstuv-wxyz3')
    )
  })

  it('отказывается работать с неполным кодом, а не выдаёт отпечаток мусора', async () => {
    await expect(deriveRecoveryVerifier('abcde-fghij')).rejects.toThrow(/не полностью/)
    await expect(deriveRecoveryVerifier('')).rejects.toThrow(/не полностью/)
  })

  it('НЕ открывает обёртку, сделанную тем же кодом', async () => {
    // Главное свойство: соль у отпечатка своя и фиксированная, у обёрток — случайная.
    // Значит отпечаток не годится как секрет для unwrap, даже зная его целиком.
    const umk = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
      'encrypt',
      'decrypt'
    ])
    const wrapped = await wrapMasterKey(umk, code)
    const verifier = await deriveRecoveryVerifier(code)
    await expect(unwrapMasterKey(wrapped, verifier)).rejects.toBeDefined()
    // А сам код по-прежнему открывает — проверяем, что сломали не обёртку.
    await expect(unwrapMasterKey(wrapped, code)).resolves.toBeDefined()
  })
})

describe('бэкап ключа секретных чатов', () => {
  it('открывается только своим кодом и не хранит код рядом с шифротекстом', async () => {
    const smk = crypto.getRandomValues(new Uint8Array(32))
    const code = generateRecoveryCode()
    const backup = await sealSecretMasterKey(smk.buffer as ArrayBuffer, code)
    expect(backup.ciphertext).not.toContain(code)
    const opened = new Uint8Array(await openSecretMasterKey(backup, code))
    expect([...opened]).toEqual([...smk])

    const other = generateRecoveryCode()
    await expect(openSecretMasterKey(backup, other)).rejects.toBeDefined()
  })

  it('принимает код в свободном формате и даёт разный шифротекст при новой соли', async () => {
    const smk = crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer
    const code = generateRecoveryCode()
    const relaxed = code.replace(/-/g, ' ').toUpperCase()
    const first = await sealSecretMasterKey(smk, code)
    const second = await sealSecretMasterKey(smk, code)
    expect(first.ciphertext).not.toBe(second.ciphertext)
    await expect(openSecretMasterKey(first, relaxed)).resolves.toBeDefined()
  })

  it('не принимает повреждённый или чужой код вместо валидного', async () => {
    const smk = crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer
    const backup = await sealSecretMasterKey(smk, generateRecoveryCode())
    await expect(openSecretMasterKey({ ...backup, ciphertext: 'AAAA' }, generateRecoveryCode())).rejects.toBeDefined()
    await expect(openSecretMasterKey(backup, 'not-a-code')).rejects.toThrow(/Неверный формат/)
  })
})
