import { describe, expect, it } from 'vitest'
import { generateDeviceKeypair, openMasterKeyEnvelope, sealMasterKeyForDevice } from './qrTransfer'

// Конверт QR-переноса (lib/crypto/qrTransfer.ts): телефон запечатывает Master
// Key на эфемеральный ECDH-ключ нового устройства (ECDH P-256 + HKDF-SHA-256 +
// AES-GCM), сервер видит только непрозрачный JSON, открывает конверт только
// то устройство, что показало QR.

describe('qrTransfer: конверт Master Key для QR-входа', () => {
  it('запечатывает ключ на ключ устройства и открывает его только там', async () => {
    const device = await generateDeviceKeypair()
    const masterKey = 'c2VjcmV0LW1hc3Rlci1rZXktdmFsdWU='
    const envelope = await sealMasterKeyForDevice(masterKey, device.publicKeyB64)

    // Конверт — JSON версии 1 со всеми частями; самого ключа в нём нет.
    const parsed = JSON.parse(envelope) as Record<string, unknown>
    expect(parsed.v).toBe(1)
    for (const key of ['ephPub', 'salt', 'iv', 'ct']) expect(typeof parsed[key]).toBe('string')
    expect(envelope).not.toContain(masterKey)

    const opened = await openMasterKeyEnvelope(envelope, device.privateKey)
    expect(opened).toBe(masterKey)
  })

  it('чужое устройство конверт не открывает', async () => {
    const device = await generateDeviceKeypair()
    const other = await generateDeviceKeypair()
    const envelope = await sealMasterKeyForDevice('a2V5', device.publicKeyB64)
    expect(await openMasterKeyEnvelope(envelope, other.privateKey)).toBe(null)
    expect(await openMasterKeyEnvelope(envelope, device.privateKey)).toBe('a2V5')
  })

  it('битый или чужого формата конверт молча возвращает null', async () => {
    const device = await generateDeviceKeypair()
    expect(await openMasterKeyEnvelope('не JSON вообще', device.privateKey)).toBe(null)

    const parsed = JSON.parse(await sealMasterKeyForDevice('a2V5', device.publicKeyB64)) as Record<string, unknown>
    const broken = [
      JSON.stringify({ ...parsed, v: 2 }), // v2 без поля t — невалиден
      JSON.stringify({ salt: parsed.salt, iv: parsed.iv, ct: parsed.ct }),
      JSON.stringify({ ...parsed, ct: 'AAAA' }),
      JSON.stringify({ ...parsed, ephPub: 'AAAA' })
    ]
    for (const value of broken) {
      expect(await openMasterKeyEnvelope(value, device.privateKey)).toBe(null)
    }
  })
})

// Регрессия аудита 2026-11-29 (M2): v2-конверт привязан к id тикета QR-сеанса.
describe('qrTransfer: привязка конверта v2 к тикету', () => {
  it('v2 круговой обход с тем же тикетом, и ключ не светится в конверте', async () => {
    const device = await generateDeviceKeypair()
    const masterKey = 'c2VjcmV0'
    const envelope = await sealMasterKeyForDevice(masterKey, device.publicKeyB64, 'ticket_123')
    const parsed = JSON.parse(envelope) as Record<string, unknown>
    expect(parsed.v).toBe(2)
    expect(parsed.t).toBe('ticket_123')
    expect(envelope).not.toContain(masterKey)
    expect(await openMasterKeyEnvelope(envelope, device.privateKey, 'ticket_123')).toBe(masterKey)
  })

  it('конверт чужого сеанса не открывается: ни сверкой id, ни криптографией', async () => {
    const device = await generateDeviceKeypair()
    const envelope = await sealMasterKeyForDevice('a2V5', device.publicKeyB64, 'ticket_A')
    // явная сверка id на десктопе;
    expect(await openMasterKeyEnvelope(envelope, device.privateKey, 'ticket_B')).toBe(null)
    // и даже без expectedTicketId — HKDF-info другой, GCM-тег не сходится.
    expect(await openMasterKeyEnvelope(envelope, device.privateKey)).toBe(null)
  })

  it('старый телефон (v1) по-прежнему запечатывает и открывает', async () => {
    const device = await generateDeviceKeypair()
    const envelope = await sealMasterKeyForDevice('a2V5', device.publicKeyB64)
    expect(JSON.parse(envelope).v).toBe(1)
    expect(await openMasterKeyEnvelope(envelope, device.privateKey, 'ticket_A')).toBe('a2V5')
  })
})
