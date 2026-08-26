const crypto = require('crypto')

// Same updater key as client/src-tauri/tauri.conf.json. Keeping the public key
// inside the packaged application makes the release manifest independent from
// the web server that serves it.
const TAURI_UPDATER_PUBLIC_KEY = 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEEwOUMxQzI3MTZBQTM3NjUKUldSbE42b1dKeHljb0FzWE5SeWFFeE5QVFEwM2xsYzR6d0NKL1E5VzRyRmQ5cVZRRjZUYnhnRkEK'
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function decodeWrappedText(value, label) {
  const encoded = typeof value === 'string' ? value.trim() : Buffer.from(value).toString('utf8').trim()
  if (!encoded || !/^[A-Za-z0-9+/=\r\n]+$/.test(encoded)) throw new Error(`Invalid ${label}`)
  const decoded = Buffer.from(encoded.replace(/\s+/g, ''), 'base64').toString('utf8')
  if (!decoded) throw new Error(`Invalid ${label}`)
  return decoded.replace(/\r\n/g, '\n')
}

function parsePublicKey(value) {
  const lines = decodeWrappedText(value, 'updater public key').trim().split('\n')
  if (lines.length !== 2 || !lines[0].startsWith('untrusted comment: ')) {
    throw new Error('Invalid updater public key')
  }
  const raw = Buffer.from(lines[1], 'base64')
  if (raw.length !== 42 || raw.subarray(0, 2).toString('ascii') !== 'Ed') {
    throw new Error('Unsupported updater public key')
  }
  return { keyId: raw.subarray(2, 10), key: raw.subarray(10, 42) }
}

function parseSignature(value) {
  const lines = decodeWrappedText(value, 'update signature').trim().split('\n')
  if (lines.length !== 4 || !lines[0].startsWith('untrusted comment: ') || !lines[2].startsWith('trusted comment: ')) {
    throw new Error('Invalid update signature')
  }
  const raw = Buffer.from(lines[1], 'base64')
  const globalSignature = Buffer.from(lines[3], 'base64')
  if (raw.length !== 74 || globalSignature.length !== 64) throw new Error('Invalid update signature')
  const algorithm = raw.subarray(0, 2).toString('ascii')
  if (algorithm !== 'ED' && algorithm !== 'Ed') throw new Error('Unsupported update signature')
  return {
    algorithm,
    keyId: raw.subarray(2, 10),
    signature: raw.subarray(10, 74),
    trustedComment: lines[2].slice('trusted comment: '.length),
    globalSignature,
  }
}

function verifyTauriSignature(messageValue, signatureValue, publicKeyValue = TAURI_UPDATER_PUBLIC_KEY) {
  const message = Buffer.isBuffer(messageValue) ? messageValue : Buffer.from(messageValue)
  const publicKey = parsePublicKey(publicKeyValue)
  const signature = parseSignature(signatureValue)
  if (!crypto.timingSafeEqual(publicKey.keyId, signature.keyId)) return false

  const key = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey.key]),
    format: 'der',
    type: 'spki',
  })
  const signedMessage = signature.algorithm === 'ED'
    ? crypto.createHash('blake2b512').update(message).digest()
    : message
  if (!crypto.verify(null, signedMessage, key, signature.signature)) return false

  const signedComment = Buffer.concat([
    signature.signature,
    Buffer.from(signature.trustedComment, 'utf8'),
  ])
  return crypto.verify(null, signedComment, key, signature.globalSignature)
}

module.exports = { TAURI_UPDATER_PUBLIC_KEY, verifyTauriSignature }
