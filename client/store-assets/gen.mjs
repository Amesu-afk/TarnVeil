import sharp from 'sharp'
import { mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const OUT = dirname(fileURLToPath(import.meta.url))
mkdirSync(OUT, { recursive: true })

const W = 1080, H = 1920
const BG = '#0e0e15', SURF = '#16161f', SURF2 = '#1d1d27', LINE = '#2c2c3a'
const BRAND = '#7c5cff', BRAND2 = '#9b7bff', TEXT = '#edeef4', MUT = '#9a9aab', GREEN = '#27c06a', DANGER = '#f0436a'
const F = `font-family="Segoe UI, Roboto, Arial, sans-serif"`
const AV = ['#7c5cff', '#27c06a', '#e0556a', '#f0a43a', '#3aa0e0', '#c061d6']

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }

function ghost(cx, cy, k, color = BRAND) {
  const Wb = 30 * k, Hb = 34 * k, r = 10 * k, st = 20 * k, ey = 5.5 * k
  return `<path d="M ${cx - Wb} ${cy + Hb} L ${cx - Wb} ${cy} A ${Wb} ${Wb} 0 0 1 ${cx + Wb} ${cy} L ${cx + Wb} ${cy + Hb} a ${r} ${r} 0 0 1 ${-st} 0 a ${r} ${r} 0 0 1 ${-st} 0 a ${r} ${r} 0 0 1 ${-st} 0 Z" fill="${color}"/>
  <circle cx="${cx - 11 * k}" cy="${cy + 2 * k}" r="${ey}" fill="${BG}"/>
  <circle cx="${cx + 11 * k}" cy="${cy + 2 * k}" r="${ey}" fill="${BG}"/>`
}

function avatar(cx, cy, r, letter, i, online) {
  const c = AV[i % AV.length]
  let s = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}"/>` +
    `<text x="${cx}" y="${cy + r * 0.04}" font-size="${r}" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central" ${F}>${esc(letter)}</text>`
  if (online) s += `<circle cx="${cx + r * 0.7}" cy="${cy + r * 0.7}" r="${r * 0.3}" fill="${GREEN}" stroke="${SURF}" stroke-width="${r * 0.12}"/>`
  return s
}

function statusBar() {
  return `<g ${F} fill="${TEXT}">
    <text x="40" y="46" font-size="30" font-weight="600">16:29</text>
    <g transform="translate(${W - 190},22)" fill="${TEXT}">
      <rect x="0" y="6" width="26" height="18" rx="3" opacity="0.9"/>
      <path d="M40 24 q14 -20 28 0" fill="none" stroke="${TEXT}" stroke-width="4" opacity="0.9"/>
      <rect x="78" y="2" width="44" height="22" rx="6" fill="none" stroke="${TEXT}" stroke-width="3" opacity="0.9"/>
      <rect x="82" y="6" width="30" height="14" rx="3" fill="${GREEN}"/>
    </g>
  </g>`
}

function headline(l1, l2) {
  return `${ghost(70, 150, 1.15)}
    <text x="140" y="135" font-size="54" font-weight="800" fill="${TEXT}" ${F}>${esc(l1)}</text>
    <text x="140" y="200" font-size="54" font-weight="800" fill="${BRAND2}" ${F}>${esc(l2)}</text>`
}

function nav(active) {
  const items = [['Главная', 'home'], ['Чаты', 'chat'], ['Друзья', 'people'], ['Сообщества', 'grid']]
  const w = W / 4
  let s = `<rect x="0" y="${H - 130}" width="${W}" height="130" fill="${SURF}"/><rect x="0" y="${H - 130}" width="${W}" height="2" fill="${LINE}"/>`
  items.forEach(([label, key], i) => {
    const cx = w * i + w / 2, on = i === active, col = on ? BRAND : MUT
    s += `<circle cx="${cx}" cy="${H - 88}" r="${on ? 26 : 0}" fill="${BRAND}" opacity="0.16"/>`
    if (key === 'home') s += `<path d="M ${cx - 16} ${H - 80} L ${cx} ${H - 98} L ${cx + 16} ${H - 80} L ${cx + 16} ${H - 64} L ${cx - 16} ${H - 64} Z" fill="none" stroke="${col}" stroke-width="4" stroke-linejoin="round"/>`
    if (key === 'chat') s += `<rect x="${cx - 17}" y="${H - 98}" width="34" height="26" rx="8" fill="none" stroke="${col}" stroke-width="4"/><path d="M ${cx - 8} ${H - 72} l 8 10 l 8 -10" fill="none" stroke="${col}" stroke-width="4" stroke-linejoin="round"/>`
    if (key === 'people') s += `<circle cx="${cx}" cy="${H - 92}" r="11" fill="none" stroke="${col}" stroke-width="4"/><path d="M ${cx - 18} ${H - 62} q 18 -24 36 0" fill="none" stroke="${col}" stroke-width="4"/>`
    if (key === 'grid') { for (const [dx, dy] of [[-10, -10], [10, -10], [-10, 10], [10, 10]]) s += `<rect x="${cx + dx - 7}" y="${H - 90 + dy - 7}" width="14" height="14" rx="4" fill="none" stroke="${col}" stroke-width="4"/>` }
    s += `<text x="${cx}" y="${H - 30}" font-size="22" font-weight="${on ? 700 : 500}" fill="${col}" text-anchor="middle" ${F}>${label}</text>`
  })
  return s
}

function card(x, y, w, h, r = 28, fill = SURF) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${LINE}" stroke-width="2"/>`
}
function chip(x, y, label, on) {
  const w = label.length * 17 + 50
  return `<rect x="${x}" y="${y}" width="${w}" height="58" rx="29" fill="${on ? BRAND : SURF2}" stroke="${on ? BRAND : LINE}" stroke-width="2"/>` +
    `<text x="${x + w / 2}" y="${y + 38}" font-size="26" font-weight="600" fill="${on ? '#fff' : MUT}" text-anchor="middle" ${F}>${esc(label)}</text>`
}

// ---------- Контент экранов ----------

// 1. Главная — друзья онлайн
function screenHome() {
  let s = headline('Все друзья —', 'на связи')
  const friends = [['Аня', 'А', 0, 'играет в Dota'], ['Макс', 'М', 1, 'в сети'], ['Лена', 'Л', 2, 'слушает музыку'], ['Игорь', 'И', 4, 'в сети']]
  s += `<text x="60" y="330" font-size="30" font-weight="700" fill="${MUT}" ${F}>СЕЙЧАС В СЕТИ</text>`
  let y = 370
  for (const [name, L, i, st] of friends) {
    s += card(48, y, W - 96, 130)
    s += avatar(120, y + 65, 44, L, i, true)
    s += `<text x="190" y="${y + 56}" font-size="34" font-weight="700" fill="${TEXT}" ${F}>${name}</text>`
    s += `<text x="190" y="${y + 98}" font-size="27" fill="${MUT}" ${F}>${st}</text>`
    s += `<rect x="${W - 230}" y="${y + 40}" width="150" height="56" rx="28" fill="${BRAND}"/><text x="${W - 155}" y="${y + 78}" font-size="26" font-weight="700" fill="#fff" text-anchor="middle" ${F}>Написать</text>`
    y += 150
  }
  s += card(48, y + 10, W - 96, 150)
  s += `<text x="90" y="${y + 75}" font-size="34" font-weight="700" fill="${TEXT}" ${F}>Мои сообщества</text>`
  s += `<text x="90" y="${y + 120}" font-size="27" fill="${MUT}" ${F}>5 сообществ · 12 онлайн</text>`
  s += ghost(W - 130, y + 80, 0.9, BRAND)
  return s + nav(0)
}

// 2. Личный чат
function screenChat() {
  let s = `<rect x="0" y="70" width="${W}" height="120" fill="${SURF}"/>`
  s += avatar(95, 130, 42, 'А', 0, true)
  s += `<text x="160" y="120" font-size="36" font-weight="700" fill="${TEXT}" ${F}>Аня</text>`
  s += `<text x="160" y="162" font-size="26" fill="${GREEN}" ${F}>в сети</text>`
  s += `<rect x="0" y="190" width="${W}" height="2" fill="${LINE}"/>`
  s += `<rect x="${W / 2 - 95}" y="240" width="190" height="56" rx="28" fill="${SURF2}"/><text x="${W / 2}" y="277" font-size="26" fill="${MUT}" text-anchor="middle" ${F}>Сегодня</text>`
  const msgs = [
    [0, 'Привет! Как дела? 👻', 350],
    [1, 'Привет! Тестирую TarnVeil', 480],
    [0, 'Уже скачала — огонь!', 610],
    [1, 'Тут и звонки, и сообщества', 740],
    [0, 'Давай созвонимся вечером 🎧', 870],
    [1, 'Давай! В 20:00 👍', 1000],
  ]
  for (const [side, txt, y] of msgs) {
    const w = Math.min(720, txt.length * 17 + 90)
    if (side === 1) {
      s += `<rect x="${W - 60 - w}" y="${y}" width="${w}" height="92" rx="26" fill="${BRAND}"/>`
      s += `<text x="${W - 60 - w + 36}" y="${y + 56}" font-size="29" fill="#fff" ${F}>${esc(txt)}</text>`
    } else {
      s += `<rect x="60" y="${y}" width="${w}" height="92" rx="26" fill="${SURF2}" stroke="${LINE}" stroke-width="2"/>`
      s += `<text x="${96}" y="${y + 56}" font-size="29" fill="${TEXT}" ${F}>${esc(txt)}</text>`
    }
  }
  // композер
  s += `<rect x="40" y="${H - 250}" width="${W - 200}" height="96" rx="48" fill="${SURF2}" stroke="${LINE}" stroke-width="2"/>`
  s += `<text x="85" y="${H - 192}" font-size="30" fill="${MUT}" ${F}>Сообщение…</text>`
  s += `<circle cx="${W - 105}" cy="${H - 202}" r="58" fill="${BRAND}"/><path d="M ${W - 130} ${H - 202} l 50 0 m -22 -22 l 22 22 l -22 22" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`
  return s
}

// 3. Звонок
function screenCall() {
  let s = `<defs><radialGradient id="cg" cx="50%" cy="38%" r="70%"><stop offset="0%" stop-color="#241a4d"/><stop offset="100%" stop-color="${BG}"/></radialGradient></defs>`
  s += `<rect x="0" y="56" width="${W}" height="${H - 56}" fill="url(#cg)"/>`
  s += `<text x="${W / 2}" y="200" font-size="30" font-weight="600" fill="${MUT}" text-anchor="middle" ${F}>ГОЛОСОВОЙ ЗВОНОК</text>`
  // пульсация
  for (const [r, o] of [[330, 0.06], [270, 0.1], [210, 0.16]]) s += `<circle cx="${W / 2}" cy="640" r="${r}" fill="${BRAND}" opacity="${o}"/>`
  s += avatar(W / 2, 640, 160, 'А', 0, false)
  s += `<text x="${W / 2}" y="900" font-size="52" font-weight="800" fill="${TEXT}" text-anchor="middle" ${F}>Аня</text>`
  s += `<text x="${W / 2}" y="958" font-size="32" fill="${GREEN}" text-anchor="middle" ${F}>● В разговоре · 12:34</text>`
  s += `<text x="${W / 2}" y="1140" font-size="30" fill="${MUT}" text-anchor="middle" ${F}>Кристально чистый звук и видео</text>`
  // кнопки
  const by = 1640, btns = [[W / 2 - 260, SURF2, 'mic'], [W / 2, SURF2, 'cam'], [W / 2 + 260, DANGER, 'end']]
  for (const [cx, col, k] of btns) {
    s += `<circle cx="${cx}" cy="${by}" r="76" fill="${col}"/>`
    if (k === 'mic') s += `<rect x="${cx - 16}" y="${by - 36}" width="32" height="50" rx="16" fill="#fff"/><path d="M ${cx - 30} ${by + 2} a 30 30 0 0 0 60 0 M ${cx} ${by + 32} v 20" fill="none" stroke="#fff" stroke-width="5"/>`
    if (k === 'cam') s += `<rect x="${cx - 34}" y="${by - 24}" width="50" height="48" rx="12" fill="#fff"/><path d="M ${cx + 16} ${by - 6} l 26 -16 v 44 l -26 -16 Z" fill="#fff"/>`
    if (k === 'end') s += `<path d="M ${cx - 34} ${by + 6} q 34 -34 68 0 l -12 22 q -22 -12 -44 0 Z" fill="#fff"/>`
  }
  return s
}

// 4. Сообщества
function screenCommunities() {
  let s = headline('Сообщества', 'по интересам')
  s += chip(60, 290, 'Все', true) + chip(180, 290, 'Управляю', false) + chip(420, 290, 'Игры', false)
  const list = [['Геймеры', 'Г', 0, '128 участников · 24 онлайн'], ['Музыка', 'М', 5, '64 участника · 9 онлайн'], ['Дизайн', 'Д', 3, '42 участника · 5 онлайн'], ['Кодеры', 'К', 4, '88 участников · 17 онлайн']]
  let y = 400
  for (const [name, L, i, sub] of list) {
    s += card(48, y, W - 96, 200)
    s += `<rect x="48" y="${y}" width="14" height="200" rx="7" fill="${AV[i % AV.length]}"/>`
    s += avatar(160, y + 100, 56, L, i, false)
    s += `<text x="250" y="${y + 88}" font-size="38" font-weight="700" fill="${TEXT}" ${F}>${name}</text>`
    s += `<text x="250" y="${y + 140}" font-size="28" fill="${MUT}" ${F}>${sub}</text>`
    s += `<rect x="${W - 210}" y="${y + 68}" width="140" height="64" rx="32" fill="${SURF2}" stroke="${BRAND}" stroke-width="2"/><text x="${W - 140}" y="${y + 109}" font-size="27" font-weight="700" fill="${BRAND}" text-anchor="middle" ${F}>Открыть</text>`
    y += 222
  }
  return s + nav(3)
}

// 5. Обсуждения
function screenForum() {
  let s = headline('Темы и', 'обсуждения')
  const list = [
    ['📌 Правила сообщества', 'Читаем перед общением', 'Аня', 0, '24', true],
    ['Лучшие игры 2026', 'Делимся подборками и впечатлениями', 'Макс', 1, '57', false],
    ['Помощь новичкам', 'Задавайте любые вопросы здесь', 'Лена', 2, '31', false],
    ['Голосовые вечера', 'Собираемся по пятницам в 20:00', 'Игорь', 4, '18', false],
  ]
  let y = 300
  for (const [title, prev, author, i, posts, pin] of list) {
    s += card(48, y, W - 96, 230, 28, pin ? '#1a1730' : SURF)
    if (pin) s += `<rect x="48" y="${y}" width="${W - 96}" height="230" rx="28" fill="none" stroke="${BRAND}" stroke-width="2"/>`
    s += `<rect x="84" y="${y + 40}" width="64" height="64" rx="18" fill="${SURF2}"/><path d="M 100 ${y + 60} h 32 M 100 ${y + 74} h 24" stroke="${BRAND}" stroke-width="5" stroke-linecap="round"/>`
    s += `<text x="180" y="${y + 70}" font-size="36" font-weight="700" fill="${TEXT}" ${F}>${esc(title)}</text>`
    s += `<text x="180" y="${y + 118}" font-size="28" fill="${MUT}" ${F}>${esc(prev)}</text>`
    s += avatar(110, y + 178, 26, author[0], i, false)
    s += `<text x="150" y="${y + 188}" font-size="26" fill="${MUT}" ${F}>${author}</text>`
    s += `<text x="${W - 90}" y="${y + 188}" font-size="26" fill="${MUT}" text-anchor="end" ${F}>💬 ${posts} сообщений</text>`
    y += 252
  }
  return s + nav(3)
}

const screens = [
  ['01_home', screenHome()],
  ['02_chat', screenChat()],
  ['03_call', screenCall()],
  ['04_communities', screenCommunities()],
  ['05_forum', screenForum()],
]

for (const [name, content] of screens) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="${BG}"/>
    ${statusBar()}
    ${content}
  </svg>`
  const out = join(OUT, `tarnveil_${name}.png`)
  await sharp(Buffer.from(svg)).png().toFile(out)
  console.log('✓', out)
}
console.log('Готово: 5 PNG в', OUT)
