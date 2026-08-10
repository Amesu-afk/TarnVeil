// Генератор ключа восстановления администратора.
//
// Запускать ОДИН раз и только на своей машине:
//   node client/scripts/gen-escrow-key.cjs
//
// Открытая половина печатается в консоль — её надо вписать в
// client/src/lib/crypto/escrowKey.ts и пересобрать клиент. Она не секретна.
//
// Закрытая половина пишется в файл рядом (по умолчанию tarnveil-escrow.key) и
// НЕ ДОЛЖНА попадать ни в git, ни на VPS, ни в браузер обычного пользователя.
// Именно она даёт возможность восстановить переписку — обращаться с ней как с
// мастер-ключом: хранить офлайн, желательно на съёмном носителе, и не копировать
// на сервер даже временно. Если файл потерян — восстановление администратором
// перестаёт работать для ВСЕХ уже созданных аккаунтов (новые обёртки лягут на
// новый ключ, старые останутся нечитаемыми навсегда).
const { webcrypto } = require('node:crypto')
const { writeFileSync, existsSync } = require('node:fs')
const { resolve } = require('node:path')

const subtle = webcrypto.subtle
const b64 = (buf) => Buffer.from(buf).toString('base64')

async function main() {
  const out = resolve(process.argv[2] || 'tarnveil-escrow.key')
  if (existsSync(out)) {
    throw new Error(
      `Файл ${out} уже существует. Перезапись отменена: если это действующий ключ, ` +
        'его потеря сделает нечитаемой переписку всех аккаунтов, созданных с ним.'
    )
  }

  // Та же кривая, что у пользовательских ключей, — чтобы обёртка считалась
  // обычным ECDH и в браузере, и здесь, без отдельной реализации.
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
  const publicKey = b64(await subtle.exportKey('spki', pair.publicKey))
  const privateKey = b64(await subtle.exportKey('pkcs8', pair.privateKey))

  writeFileSync(out, privateKey + '\n', { mode: 0o600 })

  console.log('Закрытая половина сохранена:', out)
  console.log('  ХРАНИТЬ ОФЛАЙН. Не коммитить, не класть на сервер, не терять.\n')
  console.log('Открытую половину вписать в client/src/lib/crypto/escrowKey.ts:\n')
  console.log(`export const ADMIN_ESCROW_PUBLIC_KEY = '${publicKey}'\n`)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
