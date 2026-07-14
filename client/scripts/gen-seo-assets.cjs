/*
 * Генерация растровых SEO-ассетов из public/logo-ghost.svg через sharp.
 * Запуск:  node scripts/gen-seo-assets.cjs   (из папки client/)
 *
 * Пишет в public/:
 *   og-cover.png        1200×630  — картинка превью ссылки (Open Graph / Twitter)
 *   apple-touch-icon.png 180×180  — иконка на домашнем экране iOS (непрозрачный фон)
 *   favicon-96.png        96×96   — фавиконка для Яндекса/Google/вкладок
 *   favicon-32.png        32×32   — фавиконка вкладки
 *
 * SVG-фавиконка (logo-ghost.svg) и эти PNG прописаны в index.html / about.html / privacy.html.
 */
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')

const PUB = path.join(__dirname, '..', 'public')
const logoSvg = fs.readFileSync(path.join(PUB, 'logo-ghost.svg'))
const FONT = 'Segoe UI, Arial, sans-serif'

// Баннер 1200×630: тёмный фон + фиолетовое сияние + текст. Призрак допишем композитом.
const coverBg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <defs>
    <radialGradient id="glow" cx="24%" cy="6%" r="62%">
      <stop offset="0" stop-color="#6b4ed6" stop-opacity="0.30"/>
      <stop offset="0.55" stop-color="#6b4ed6" stop-opacity="0.06"/>
      <stop offset="1" stop-color="#6b4ed6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="90%" cy="94%" r="50%">
      <stop offset="0" stop-color="#b960e9" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#b960e9" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#181818"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <rect width="1200" height="630" fill="url(#glow2)"/>
  <rect x="0" y="0" width="1200" height="6" fill="#6b4ed6"/>
  <text x="92" y="236" font-family="${FONT}" font-size="22" font-weight="700" letter-spacing="3.2" fill="#a998ff">ОБЩЕНИЕ БЕЗ ЛИШНЕГО ШУМА</text>
  <text x="88" y="356" font-family="${FONT}" font-size="122" font-weight="800" letter-spacing="-3" fill="#f2f0ff">TarnVeil</text>
  <text x="92" y="420" font-family="${FONT}" font-size="42" font-weight="500" fill="#d6d9e6">Мессенджер, сообщества и звонки</text>
  <text x="92" y="474" font-family="${FONT}" font-size="27" font-weight="500" fill="#9aa0b2">Веб · Windows · Android</text>
  <text x="92" y="566" font-family="${FONT}" font-size="30" font-weight="700" fill="#a998ff">tarnveil.ru</text>
</svg>`

async function main() {
  const ghostCover = await sharp(logoSvg).resize(430, 430, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  const ghostApple = await sharp(logoSvg).resize(156, 156, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()

  await sharp(Buffer.from(coverBg))
    .composite([{ input: ghostCover, left: 766, top: 100 }])
    .png().toFile(path.join(PUB, 'og-cover.png'))

  await sharp({ create: { width: 180, height: 180, channels: 4, background: '#181818' } })
    .composite([{ input: ghostApple, left: 12, top: 12 }])
    .png().toFile(path.join(PUB, 'apple-touch-icon.png'))

  await sharp(logoSvg).resize(96, 96).png().toFile(path.join(PUB, 'favicon-96.png'))
  await sharp(logoSvg).resize(32, 32).png().toFile(path.join(PUB, 'favicon-32.png'))

  for (const f of ['og-cover.png', 'apple-touch-icon.png', 'favicon-96.png', 'favicon-32.png']) {
    console.log(f, fs.statSync(path.join(PUB, f)).size + 'B')
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
