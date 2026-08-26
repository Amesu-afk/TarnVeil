const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const test = require('node:test')
const { verifyTauriSignature } = require('./minisign.cjs')

function wrapped(value) {
  return Buffer.from(value, 'utf8').toString('base64')
}

function fixture(message) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const rawPublicKey = spki.subarray(-32)
  const keyId = crypto.randomBytes(8)
  const publicValue = wrapped(`untrusted comment: test updater key\n${Buffer.concat([Buffer.from('Ed'), keyId, rawPublicKey]).toString('base64')}\n`)
  const digest = crypto.createHash('blake2b512').update(message).digest()
  const signature = crypto.sign(null, digest, privateKey)
  const trustedComment = 'timestamp:1\tfile:desktop-release.json\thashed'
  const globalSignature = crypto.sign(null, Buffer.concat([signature, Buffer.from(trustedComment)]), privateKey)
  const signatureValue = wrapped([
    'untrusted comment: test signature',
    Buffer.concat([Buffer.from('ED'), keyId, signature]).toString('base64'),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString('base64'),
    '',
  ].join('\n'))
  return { publicValue, signatureValue }
}

test('accepts a valid Tauri/minisign signature', () => {
  const message = Buffer.from('{"version":"2.6.3"}\n')
  const { publicValue, signatureValue } = fixture(message)
  assert.equal(verifyTauriSignature(message, signatureValue, publicValue), true)
})

test('rejects a modified manifest and a modified trusted comment', () => {
  const message = Buffer.from('{"version":"2.6.3"}\n')
  const { publicValue, signatureValue } = fixture(message)
  assert.equal(verifyTauriSignature(Buffer.from('{"version":"9.9.9"}\n'), signatureValue, publicValue), false)

  const inner = Buffer.from(signatureValue, 'base64').toString('utf8').replace('timestamp:1', 'timestamp:2')
  assert.equal(verifyTauriSignature(message, wrapped(inner), publicValue), false)
})
