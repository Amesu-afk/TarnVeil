const fs = require('node:fs')
const path = require('node:path')

const clientRoot = path.join(__dirname, '..')
const publicRoot = path.join(clientRoot, 'public')
const origin = 'https://tarnveil.ru'
const pages = [
  { file: path.join(clientRoot, 'index.html'), url: '/' },
  { file: path.join(publicRoot, 'en', 'index.html'), url: '/en/index.html' },
  { file: path.join(publicRoot, 'microphone-help.html'), url: '/microphone-help.html' },
  { file: path.join(publicRoot, 'voice-room-guide.html'), url: '/voice-room-guide.html' },
  { file: path.join(publicRoot, 'about.html'), url: '/about.html' },
  { file: path.join(publicRoot, 'manifest.html'), url: '/manifest.html' },
  { file: path.join(publicRoot, 'en', 'manifest.html'), url: '/en/manifest.html' },
  { file: path.join(publicRoot, 'web-messenger.html'), url: '/web-messenger.html' },
  { file: path.join(publicRoot, 'communities.html'), url: '/communities.html' },
  { file: path.join(publicRoot, 'voice-and-video.html'), url: '/voice-and-video.html' },
  { file: path.join(publicRoot, 'keyboard-noise-demo.html'), url: '/keyboard-noise-demo.html' },
  { file: path.join(publicRoot, 'en', 'remove-keyboard-noise.html'), url: '/en/remove-keyboard-noise.html' },
  { file: path.join(publicRoot, 'for-gamers.html'), url: '/for-gamers.html' },
  { file: path.join(publicRoot, 'for-streamers.html'), url: '/for-streamers.html' },
  { file: path.join(publicRoot, 'for-study.html'), url: '/for-study.html' },
  { file: path.join(publicRoot, 'for-teams.html'), url: '/for-teams.html' },
  // Юридические страницы остаются доступными по ссылкам, но не участвуют в поиске:
  // иначе политика встаёт в выдаче раньше страницы входа.
  { file: path.join(publicRoot, 'privacy.html'), url: '/privacy.html', noindex: true },
  { file: path.join(publicRoot, 'en', 'privacy.html'), url: '/en/privacy.html', noindex: true },
  ...['about', 'web-messenger', 'communities', 'voice-and-video'].map(name => ({
    file: path.join(publicRoot, 'en', `${name}.html`), url: `/en/${name}.html`,
  })),
  { file: path.join(clientRoot, 'check-audio.html'), url: '/check-audio.html' },
]

const errors = []
const titles = new Map()
const canonicals = new Map()
const descriptions = new Map()
const alternates = new Map()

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
  if ([...html.matchAll(/<h1(?:\s[^>]*)?>/gi)].length !== 1) errors.push(`${relative}: нужен ровно один <h1>`)
  const robots = first(html, /<meta\s+name="robots"\s+content="([^"]+)"/i)
  if (page.noindex) {
    if (!/\bnoindex\b/i.test(robots)) errors.push(`${relative}: юридическая страница должна быть noindex`)
  } else if (!robots || /\bnoindex\b/i.test(robots)) {
    errors.push(`${relative}: публичная страница должна разрешать индексирование`)
  }
  const languages = new Map()
  for (const match of html.matchAll(/<link\s+rel="alternate"\s+hreflang="([^"]+)"\s+href="([^"]+)"\s*\/?>/gi)) {
    if (languages.has(match[1])) errors.push(`${relative}: повторяется hreflang ${match[1]}`)
    languages.set(match[1], match[2])
  }
  alternates.set(`${origin}${page.url}`, languages)
  for (const src of [...html.matchAll(/<img\b[^>]*\bsrc="(\/[^"?#]+)"/g)].map(match => match[1])) {
    if (!fs.existsSync(path.join(publicRoot, src))) errors.push(`${relative}: отсутствует изображение ${src}`)
  }
  for (const href of [...html.matchAll(/<a\b[^>]*\bhref="(\/[^"?#]*\.html)(?:[?#][^"]*)?"/g)].map(match => match[1])) {
    const target = href === '/check-audio.html' ? path.join(clientRoot, 'check-audio.html') : path.join(publicRoot, href)
    if (!fs.existsSync(target)) errors.push(`${relative}: не найдена внутренняя страница ${href}`)
  }
  for (const data of html.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(data[1]) } catch { errors.push(`${relative}: повреждена разметка JSON-LD`) }
  }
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
  if (description) {
    const previous = descriptions.get(description)
    if (previous) errors.push(`${relative}: description дублирует ${previous}`)
    else descriptions.set(description, relative)
  }
  if (canonical) {
    const previous = canonicals.get(canonical)
    if (previous) errors.push(`${relative}: canonical дублирует ${previous}`)
    else canonicals.set(canonical, relative)
  }
}

for (const [url, languages] of alternates) {
  if (!languages.size) continue // Не объявляем несуществующий перевод.
  if (![...languages.values()].includes(url)) errors.push(`${url}: нет ссылки hreflang на саму страницу`)
  for (const [language, target] of languages) {
    const reverse = alternates.get(target)
    if (!reverse) errors.push(`${url}: hreflang ${language} ведёт на непроверяемую страницу ${target}`)
    else if (![...reverse.values()].includes(url)) errors.push(`${url}: нет обратной hreflang-ссылки из ${target}`)
    else for (const [code, sibling] of languages) {
      if (reverse.get(code) !== sibling) errors.push(`${url}: hreflang ${code} расходится с ${target}`)
    }
  }
}

const robotsText = fs.readFileSync(path.join(publicRoot, 'robots.txt'), 'utf8')
if (!robotsText.includes(`Sitemap: ${origin}/sitemap.xml`)) errors.push('robots.txt: отсутствует актуальный Sitemap')
const deniedPrefixes = [...robotsText.matchAll(/^Disallow:\s*(\/\S*)/gm)].map(match => match[1])
for (const page of pages) {
  if (deniedPrefixes.some(prefix => page.url.startsWith(prefix))) errors.push(`robots.txt: публичная страница ${page.url} закрыта`)
}

const sitemap = fs.readFileSync(path.join(publicRoot, 'sitemap.xml'), 'utf8')
const sitemapUrls = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]))
for (const url of sitemapUrls) {
  const known = pages.find(page => `${origin}${page.url}` === url)
  if (!known) errors.push(`sitemap.xml: страница не проверяется: ${url}`)
  else if (known.noindex) errors.push(`sitemap.xml: noindex-страница ${url} не должна попадать в sitemap`)
}
for (const page of pages) {
  if (page.noindex) continue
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

console.log(`SEO-проверка пройдена: ${pages.filter(page => !page.noindex).length} индексируемых страниц, уникальные title и canonical, sitemap и перелинковка в порядке.`)
