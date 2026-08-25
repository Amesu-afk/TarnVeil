const fs = require('node:fs')
const path = require('node:path')

const clientRoot = path.join(__dirname, '..')
const publicRoot = path.join(clientRoot, 'public')
const origin = 'https://tarnveil.ru'
const pages = [
  { file: path.join(clientRoot, 'index.html'), url: '/' },
  { file: path.join(publicRoot, 'about.html'), url: '/about.html' },
  { file: path.join(publicRoot, 'web-messenger.html'), url: '/web-messenger.html' },
  { file: path.join(publicRoot, 'communities.html'), url: '/communities.html' },
  { file: path.join(publicRoot, 'voice-and-video.html'), url: '/voice-and-video.html' },
  { file: path.join(publicRoot, 'keyboard-noise-demo.html'), url: '/keyboard-noise-demo.html' },
  { file: path.join(publicRoot, 'en', 'remove-keyboard-noise.html'), url: '/en/remove-keyboard-noise.html' },
  { file: path.join(publicRoot, 'for-gamers.html'), url: '/for-gamers.html' },
  { file: path.join(publicRoot, 'for-streamers.html'), url: '/for-streamers.html' },
  { file: path.join(publicRoot, 'for-study.html'), url: '/for-study.html' },
  { file: path.join(publicRoot, 'for-teams.html'), url: '/for-teams.html' },
  { file: path.join(publicRoot, 'privacy.html'), url: '/privacy.html' },
  { file: path.join(publicRoot, 'en', 'privacy.html'), url: '/en/privacy.html' },
]

const errors = []
const titles = new Map()
const canonicals = new Map()

function first(html, regex) {
  return html.match(regex)?.[1]?.trim() ?? ''
}

for (const page of pages) {
  const html = fs.readFileSync(page.file, 'utf8')
  const relative = path.relative(clientRoot, page.file)
  const title = first(html, /<title>([^<]+)<\/title>/i)
  const description = first(html, /<meta\s+name="description"\s+content="([^"]+)"\s*\/?>/i)
  const canonical = first(html, /<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?>/i)
  const h1 = first(html, /<h1(?:\s[^>]*)?>([^<]+)<\/h1>/i)

  if (!title) errors.push(`${relative}: нет <title>`)
  if (!description) errors.push(`${relative}: нет meta description`)
  if (!canonical) errors.push(`${relative}: нет canonical`)
  if (!h1) errors.push(`${relative}: нет текстового <h1>`)
  if (html.includes('\uFFFD')) errors.push(`${relative}: найден символ повреждённой кодировки`)
  if (page.file.startsWith(`${publicRoot}${path.sep}`) && !html.includes('<script defer src="/metrika.js"></script>')) {
    errors.push(`${relative}: не подключена Яндекс.Метрика`)
  }

  const expectedCanonical = page.url === '/' ? `${origin}/` : `${origin}${page.url}`
  if (canonical && canonical !== expectedCanonical) {
    errors.push(`${relative}: canonical ${canonical} не совпадает с ${expectedCanonical}`)
  }

  if (title) {
    const previous = titles.get(title)
    if (previous) errors.push(`${relative}: title дублирует ${previous}`)
    else titles.set(title, relative)
  }
  if (canonical) {
    const previous = canonicals.get(canonical)
    if (previous) errors.push(`${relative}: canonical дублирует ${previous}`)
    else canonicals.set(canonical, relative)
  }
}

const sitemap = fs.readFileSync(path.join(publicRoot, 'sitemap.xml'), 'utf8')
const sitemapUrls = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]))
for (const page of pages) {
  const expected = page.url === '/' ? `${origin}/` : `${origin}${page.url}`
  if (!sitemapUrls.has(expected)) errors.push(`sitemap.xml: нет ${expected}`)
}

const about = fs.readFileSync(path.join(publicRoot, 'about.html'), 'utf8')
for (const url of ['/web-messenger.html', '/communities.html', '/voice-and-video.html']) {
  if (!about.includes(`href="${url}"`)) errors.push(`about.html: нет внутренней ссылки ${url}`)
}

if (errors.length) {
  console.error(`SEO-проверка не пройдена (${errors.length}):`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log(`SEO-проверка пройдена: ${pages.length} страниц, уникальные title и canonical, sitemap и перелинковка в порядке.`)
