// Конверт для переноса Master Key между устройствами при QR-входе.
//
// Подтверждающий телефон шифрует ключ на эфемерный ECDH-ключ нового устройства,
// открытый ключ которого сервер знает с начала тикета. Сервер видит только
// непрозрачный конверт; приватный ключ нового устройства не покидает браузер.
//
// Формат конверта — JSON: { v: 1, ephPub, salt, iv, ct }. Ключ AES-GCM выводится
// через ECDH P-256 + HKDF-SHA-256 с доменным разделителем tarnveil-qr-v1.
//
// Формат v2 ({ v: 2, t, … }) привязывает конверт к id тикета: конверт, выданный
// для одного QR-сеанса, не открывается и не подсовывается вместо конверта другого
// (перехват/подмена envelope между approve и claim на сервере становится
// бесполезной). v1 читается ради совместимости со старыми телефонами.

const encoder = new TextEncoder()
const decoder = new TextDecoder()
// Доменные разделители HKDF: v1 — исторический, v2 — с привязкой к id тикета.
const QR_INFO_PREFIX_V1 = 'tarnveil-qr-v1'
const QR_INFO_PREFIX_V2 = 'tarnveil-qr-v2'

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

// Uint8Array может быть вью на больший буфер — копируем нужный срез в ArrayBuffer,
// иначе WebCrypto получит лишние байты.
function buffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
}

function subtle(): SubtleCrypto {
  if (!crypto.subtle) throw new Error('WebCrypto недоступен: нужен HTTPS или localhost')
  return crypto.subtle
}

export interface DeviceKeypair {
  publicKeyB64: string
  privateKey: CryptoKey
}

// Эфемерная пара на один тикет: приватный ключ живёт в памяти компонента,
// пока QR на экране, и выбрасывается вместе с ним.
export async function generateDeviceKeypair(): Promise<DeviceKeypair> {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const raw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey))
  return { publicKeyB64: toBase64(raw), privateKey: pair.privateKey }
}

async function deriveAesKey(
  privateKey: CryptoKey,
  peerPublicB64: string,
  salt: Uint8Array,
  info: string
): Promise<CryptoKey> {
  const peer = await subtle().importKey(
    'raw',
    buffer(fromBase64(peerPublicB64)),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const shared = await subtle().deriveBits({ name: 'ECDH', public: peer }, privateKey, 256)
  const hkdf = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return subtle().deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: buffer(salt),
      info: buffer(encoder.encode(info))
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// Телефонная сторона: запечатать Master Key для устройства, показавшего QR.
// ticketId необязателен: с ним конверт привязан к сеансу входа (v2), без — старый формат (v1).
export async function sealMasterKeyForDevice(
  masterKeyB64: string,
  devicePublicB64: string,
  ticketId?: string
): Promise<string> {
  const phone = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const info = ticketId ? `${QR_INFO_PREFIX_V2}|${ticketId}` : QR_INFO_PREFIX_V1
  const key = await deriveAesKey(phone.privateKey, devicePublicB64, salt, info)
  const ciphertext = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv: buffer(iv) }, key, buffer(encoder.encode(masterKeyB64)))
  )
  const publicKey = new Uint8Array(await subtle().exportKey('raw', phone.publicKey))
  const envelope: Record<string, string | number> = {
    v: ticketId ? 2 : 1,
    ephPub: toBase64(publicKey),
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ciphertext)
  }
  if (ticketId) envelope.t = ticketId
  return JSON.stringify(envelope)
}

// Сторона нового устройства: открыть конверт своим эфемерным ключом.
// expectedTicketId сверяется с полем t у v2-конвертов — подменный envelope из чужого
// сеанса не открывается, даже если сервер его переложил.
export async function openMasterKeyEnvelope(
  envelope: string,
  devicePrivateKey: CryptoKey,
  expectedTicketId?: string
): Promise<string | null> {
  try {
    const parsed = JSON.parse(envelope) as {
      v?: number
      t?: string
      ephPub?: string
      salt?: string
      iv?: string
      ct?: string
    }
    if (
      (parsed.v !== 1 && parsed.v !== 2) ||
      typeof parsed.ephPub !== 'string' ||
      typeof parsed.salt !== 'string' ||
      typeof parsed.iv !== 'string' ||
      typeof parsed.ct !== 'string'
    ) {
      return null
    }
    let info = QR_INFO_PREFIX_V1
    if (parsed.v === 2) {
      // v2 без ожидаемого id — приём запрещён: иначе десктоп, не передающий свой
      // тикет, молча принял бы неподвязанный конверт.
      if (typeof parsed.t !== 'string' || !parsed.t || expectedTicketId === undefined || parsed.t !== expectedTicketId) {
        return null
      }
      info = `${QR_INFO_PREFIX_V2}|${parsed.t}`
    }
    const key = await deriveAesKey(devicePrivateKey, parsed.ephPub, fromBase64(parsed.salt), info)
    const plaintext = await subtle().decrypt(
      { name: 'AES-GCM', iv: buffer(fromBase64(parsed.iv)) },
      key,
      buffer(fromBase64(parsed.ct))
    )
    return decoder.decode(plaintext)
  } catch {
    return null
  }
}
