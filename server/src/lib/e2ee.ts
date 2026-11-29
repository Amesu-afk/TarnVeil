// Сквозное шифрование личных сообщений:
//  • "e2e:v1:" + base64(iv | ciphertext+tag)                      — legacy-формат;
//  • "e2e:v2:" + base64(iv | keyFingerprint(4) | ciphertext+tag)  — формат с привязкой
//    к паре ключей (фингерпринт = первые 4 байта SHA-256 от контекста ключей, AAD в
//    AES-GCM связан с ним; см. client/src/lib/crypto/e2ee.ts).
// Сервер не расшифровывает блоб, но обязан отличать его от обычного текста, случайно
// начавшегося с похожего префикса. Buffer.from(base64) слишком терпим: он молча
// игнорирует мусор, поэтому проверяем алфавит, padding и каноничность.
export const E2EE_V1_PREFIX = 'e2e:v1:'
export const E2EE_V2_PREFIX = 'e2e:v2:'
export const E2EE_V1_MAX_LENGTH = 8000

const IV_LEN = 12
const GCM_TAG_LEN = 16
const KEY_FP_LEN = 4
const MIN_V1_LEN = IV_LEN + GCM_TAG_LEN
const MIN_V2_LEN = IV_LEN + KEY_FP_LEN + GCM_TAG_LEN
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

// true для ЛЮБОГО корректного сквозного блоба (v1 или v2): сервер одинаково обязан
// не трогать его at-rest-шифрованием и считать «секретным» по содержимому.
export function isValidE2EEBlob(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > E2EE_V1_MAX_LENGTH) return false
  if (value.startsWith(E2EE_V1_PREFIX)) return hasCanonicalBase64(value.slice(E2EE_V1_PREFIX.length), MIN_V1_LEN)
  if (value.startsWith(E2EE_V2_PREFIX)) return hasCanonicalBase64(value.slice(E2EE_V2_PREFIX.length), MIN_V2_LEN)
  return false
}

function hasCanonicalBase64(encoded: string, minLen: number): boolean {
  if (!encoded || !BASE64.test(encoded)) return false
  const decoded = Buffer.from(encoded, 'base64')
  return decoded.length >= minLen && decoded.toString('base64') === encoded
}
