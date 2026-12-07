import Fastify from 'fastify'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import { Server } from 'socket.io'
import { healthRoutes } from './routes/health'
import { authRoutes } from './routes/auth'
import { communityRoutes } from './routes/communities'
import { channelRoutes } from './routes/channels'
import { memberRoutes } from './routes/members'
import { inviteRoutes } from './routes/invites'
import { mediaRoutes } from './routes/media'
import { uploadRoutes, UPLOAD_DIR, MAX_UPLOAD_BYTES } from './routes/upload'
import { cspDirectives, CSP_ENABLED, CSP_REPORT_ONLY } from './lib/csp'
import { adminRoutes } from './routes/admin'
import { friendsRoutes } from './routes/friends'
import { dmRoutes } from './routes/dm'
import { groupDmRoutes } from './routes/groupDms'
import { discussionsRoutes } from './routes/discussions'
import { eventsRoutes } from './routes/events'
import { readRoutes } from './routes/read'
import { pushRoutes } from './routes/push'
import { blocksRoutes } from './routes/blocks'
import { reportsRoutes } from './routes/reports'
import { keysRoutes } from './routes/keys'
import { announcementRoutes } from './routes/announcements'
import { favoritesRoutes } from './routes/favorites'
import { searchRoutes } from './routes/search'
import { gifRoutes } from './routes/gifs'
import { emojiRoutes } from './routes/emoji'
import { versionRoutes } from './routes/version'
import { securityAlertRoutes } from './routes/securityAlerts'
import { welcomeRoutes } from './routes/welcome'
import { qrLoginRoutes } from './routes/qrLogin'
import { webhookRoutes } from './routes/webhooks'
import { setupSocket } from './socket'
import { uploadsGuard } from './lib/uploadsAcl'
import fastifyStatic from '@fastify/static'
import multipart from '@fastify/multipart'
import { join } from 'path'
import { existsSync, mkdirSync } from 'fs'

// «Обёрточные» origin'ы нативных приложений. Они не зависят от окружения:
// Electron грузит клиент с file:// (Origin: null), Android WebView — с
// https://localhost или capacitor://localhost, Tauri — с tauri.localhost.
const WRAPPER_ORIGINS = new Set([
  'https://localhost',
  'capacitor://localhost',
  'ionic://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost'
])
// Дефолтный прод-домен. Список можно переопределить через CORS_ALLOWED_ORIGINS
// (через запятую), не пересобирая сервер.
const DEFAULT_WEB_ORIGINS = ['https://tarnveil.ru', 'https://www.tarnveil.ru']
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1'])

function envFlag(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase()
  if (!value) return fallback
  return value === '1' || value === 'true' || value === 'yes'
}

function allowedWebOrigins(): Set<string> {
  const configured = process.env.CORS_ALLOWED_ORIGINS
    ?.split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  return new Set(configured && configured.length > 0 ? configured : DEFAULT_WEB_ORIGINS)
}

// В проде локальные origin'ы (любой localhost:порт) — это дыра: страница на
// localhost может читать ответы API. В dev они нужны клиенту Vite; включаются
// автоматически везде, кроме NODE_ENV=production, или явно CORS_ALLOW_LOCALHOST=true.
function localhostAllowed(): boolean {
  return envFlag('CORS_ALLOW_LOCALHOST', process.env.NODE_ENV !== 'production')
}

// Origin: null присылает Electron с file://. Отличить его от sandbox-iframe нельзя,
// поэтому это отдельный осознанный переключатель: выключайте на чисто веб-деплое,
// если Electron не поддерживается.
function nullOriginAllowed(): boolean {
  return envFlag('CORS_ALLOW_NULL_ORIGIN', true)
}

export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true // same-origin или не-браузерный клиент: CORS не применяется
  if (origin === 'null') return nullOriginAllowed()
  if (WRAPPER_ORIGINS.has(origin)) return true
  if (allowedWebOrigins().has(origin)) return true
  if (!localhostAllowed()) return false
  try {
    const { hostname } = new URL(origin)
    return LOCAL_HOSTNAMES.has(hostname)
  } catch {
    return false
  }
}

// Собирает и возвращает настроенный Fastify-инстанс, ничего не слушая (без .listen()).
// Вынесено из index.ts, чтобы тесты могли делать fastify.inject() напрямую — без реального
// порта и без побочных эффектов вроде фоновой чистки вложений (см. index.ts).
export async function buildApp() {
  // Логи только warn+ (не пишем каждый запрос на диск — на медленном диске это лишняя нагрузка).
  // trustProxy: за обратным прокси (Caddy) реальный IP клиента приходит в X-Forwarded-For.
  // Без него rate-limit видел бы всех как 127.0.0.1 (один общий лимит на всех пользователей).
  // Доверяем адресам локального Caddy, а не числу хопов или произвольному клиенту.
  const fastify = Fastify({ logger: { level: 'warn' }, trustProxy: ['127.0.0.1', '::1'] })
  fastify.setErrorHandler((error, request, reply) => {
    const status = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode : 500
    if (status === 429 && typeof error === 'object' && error !== null && 'code' in error && error.code === 'rate_limited') {
      return reply.code(429).send(error)
    }
    if (status >= 500) request.log.error({ err: error }, 'Request failed')
    return reply.code(status).send({ error: status >= 500 ? 'Внутренняя ошибка сервера' : 'Некорректный запрос' })
  })

  // Security-заголовки (X-Frame-Options против кликджекинга, nosniff, Referrer-Policy и пр.).
  // CORP отключаем намеренно: =same-origin сломал бы загрузку картинок/файлов из
  // Electron-рендерера (у него другой origin).
  fastify.register(helmet, {
    contentSecurityPolicy: CSP_ENABLED ? { directives: cspDirectives(), reportOnly: CSP_REPORT_ONLY } : false,
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false
  })

  // Ограничение частоты запросов: глобальный потолок (анти-DoS). Жёсткие лимиты на /auth/*
  // заданы прямо в роутах (анти-брутфорс). Ключ — IP клиента (см. trustProxy выше).
  fastify.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    // Без своего билдера плагин отдаёт англоязычное «Too Many Requests» в поле error,
    // а клиент показывает это поле как есть — пользователь видел непонятную английскую
    // строку и не знал, сколько ждать. Теперь по-русски и со сроком.
    errorResponseBuilder: (_request, context) => {
      const seconds = Math.max(1, Math.ceil(context.ttl / 1000))
      const wait =
        seconds >= 60
          ? `${Math.ceil(seconds / 60)} мин`
          : `${seconds} сек`
      return {
        statusCode: 429,
        code: 'rate_limited',
        error: `Слишком много попыток подряд. Подождите ${wait} и попробуйте снова`,
        retryAfterSec: seconds
      }
    }
  })

  // CORS — dev-клиент на :5173 ходит к API на :3001, поэтому нужны не только GET/POST,
  // но и PATCH/DELETE/OPTIONS для настроек сообществ, удаления и прочих мутаций.
  // Пускаем только свои origin'ы вместо origin:true (гигиена: авторизация у нас и так в
  // заголовке, не в куках, но незачем разрешать чужим сайтам читать наши ответы).
  // Обёртки шлют «нестандартные» Origin, их все надо пускать: Electron грузит клиент с
  // file:// (Origin: "null"), Android WebView — https://localhost или capacitor://localhost,
  // Tauri WebView — http://tauri.localhost,
  // dev-клиент — http://localhost:5173. Запросы вовсе без Origin (curl, same-origin) CORS
  // не ограничивает по определению.
  fastify.register(cors, {
    origin: (origin, cb) => cb(null, originAllowed(origin)),
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })

  // Загрузка файлов (вложения в чат): один файл за раз. Лимит размера — единая
  // константа MAX_UPLOAD_BYTES из routes/upload (там же текст ошибки 413).
  // throwFileSizeLimit: false — при превышении поток обрезается (truncated), без исключения.
  fastify.register(multipart, {
    // /upload принимает ровно один файл и ни одного текстового поля: без явных
    // полей/частей busboy разрешал до 1000 частей и 1 МиБ на поле, то есть гигабайты
    // в памяти ещё до чтения файла.
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, fieldSize: 0, parts: 1 },
    throwFileSizeLimit: false
  })

  // HTTP-роуты
  fastify.register(healthRoutes) // /health (жив ли процесс) и /health/ready (работоспособен ли)
  fastify.register(authRoutes) // /auth/register, /auth/login, /auth/me
  fastify.register(communityRoutes) // /servers (список, создание, настройки, владение)
  fastify.register(channelRoutes) // /servers/:id/channels, /channels/:id, /categories (структура)
  fastify.register(memberRoutes) // /servers/:id/members/…, /bans, /audit (участники и модерация)
  fastify.register(inviteRoutes) // /servers/:id/invites, /invites/:code/join
  fastify.register(mediaRoutes) // /media/session (TarnMedia)
  fastify.register(uploadRoutes) // /upload
  fastify.register(adminRoutes) // /admin/users (только администратор)
  fastify.register(friendsRoutes) // /friends, /friends/requests
  fastify.register(dmRoutes) // /dm, /dm/:id/messages (личка)
  fastify.register(groupDmRoutes) // /group-dms (малые групповые диалоги)
  fastify.register(discussionsRoutes) // /servers/:id/discussions, /discussions/:id, /posts/:id/reactions (форум)
  fastify.register(eventsRoutes) // /servers/:id/events, /events/:id/rsvp, /events/upcoming (события)
  fastify.register(readRoutes) // /unread, /read (индикатор непрочитанного)
  fastify.register(pushRoutes) // /push/register, /push/unregister (FCM-токены устройств)
  fastify.register(blocksRoutes) // /blocks (блокировка пользователей)
  fastify.register(reportsRoutes) // /reports, /admin/reports (жалобы на контент)
  fastify.register(keysRoutes) // /keys/me, /keys/init, /keys/:userId (ключи E2EE лички)
  fastify.register(announcementRoutes) // /announcements, /admin/announcements (что нового)
  fastify.register(favoritesRoutes) // /favorites (избранное: друзья/сообщества)
  fastify.register(searchRoutes) // /search (посты форума и обсуждения)
  fastify.register(gifRoutes) // /gifs (поиск гифок, прокси к Klipy)
  fastify.register(emojiRoutes) // /emoji/<кодпоинты>.png (Apple-эмодзи, кэш-прокси к jsDelivr)
  fastify.register(versionRoutes) // /version (версия и коммит сборки — «О приложении»)
  fastify.register(securityAlertRoutes) // /security-alerts (вход с нового устройства)
  fastify.register(welcomeRoutes) // /welcome, /welcome/join (экран первого входа)
  fastify.register(qrLoginRoutes) // /auth/qr/* (вход по QR: тикет, подтверждение, обмен)
  fastify.register(webhookRoutes) // /servers/:id/webhooks, /api/v1/webhooks/:id/:token (боты)

  // Раздаём загруженные вложения по /uploads/<имя>. Папка должна существовать до регистрации.
  // Раздача ПРИВАТНАЯ: uploadsGuard пускает только с валидным медиа-токеном (?t=) и правами
  // на конкретный файл (вложение лички — только участникам переписки и т.д.).
  // nosniff + Content-Disposition:attachment для не-картинок — чтобы загруженный HTML/SVG
  // не исполнялся как страница с нашего origin.
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })
  const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif']
  fastify.register(async (scope) => {
    scope.addHook('onRequest', uploadsGuard)
    scope.register(fastifyStatic, {
      root: UPLOAD_DIR,
      prefix: '/uploads/',
      decorateReply: false,
      // Имена файлов случайные и не переиспользуются → кэшируем надолго (мгновенный повторный
      // показ). URL меняется вместе с медиа-токеном раз в 12 часов — кэш живёт в этих пределах.
      // Задаём через опции плагина, иначе его встроенный cacheControl перебивает ручной заголовок.
      maxAge: 31536000000, // 365 дней в мс → Cache-Control: max-age=31536000
      immutable: true,
      setHeaders: (res, filePath) => {
        res.header('X-Content-Type-Options', 'nosniff')
        const isImage = IMAGE_EXTS.some((e) => filePath.toLowerCase().endsWith(e))
        if (!isImage) res.header('Content-Disposition', 'attachment')
      }
    })
  })

  // Раздача Android-APK для скачивания прямо с сайта (кнопка в клиенте → /download/tarnveil.apk).
  // Папка downloads/ — как uploads/: вне git, переживает редеплой (git archive её не трогает).
  // no-cache, чтобы пользователи всегда получали свежий APK после пересборки.
  const DOWNLOAD_DIR = join(process.cwd(), 'downloads')
  if (!existsSync(DOWNLOAD_DIR)) mkdirSync(DOWNLOAD_DIR, { recursive: true })
  fastify.register(fastifyStatic, {
    root: DOWNLOAD_DIR,
    prefix: '/download/',
    decorateReply: false,
    cacheControl: false,
    setHeaders: (res) => {
      res.header('Cache-Control', 'no-cache')
    }
  })

  // Ассеты нейросетевого шумодава DeepFilterNet 3 (wasm ~16 МБ + модель ~8 МБ).
  // Папка dfn3/ — как downloads/: ВНЕ git, переживает редеплой. В git их класть нельзя:
  // клиент собирается на сервере из git archive, и 24 МБ ездили бы при каждом деплое.
  // preCompressed отдаёт df_bg.wasm.br (~3,2 МБ) тем, кто принимает brotli — впятеро меньше.
  // Пути version-pinned (/v3/...), файл под конкретным путём неизменен → кэш навсегда.
  const DFN_DIR = join(process.cwd(), 'dfn3')
  if (!existsSync(DFN_DIR)) mkdirSync(DFN_DIR, { recursive: true })
  fastify.register(fastifyStatic, {
    root: DFN_DIR,
    prefix: '/dfn3/',
    decorateReply: false,
    preCompressed: true,
    maxAge: 31536000000, // 365 дней
    immutable: true
  })

  // Рантайм onnxruntime для нейрошумодава, ~13 МБ. Имя префикса историческое: каскад
  // GTCRN удалён, но по /gtcrn/ort/ его загружают SmartNet и страница проверки аудио.
  // Та же схема, что у dfn3/: папка вне git, preCompressed отдаёт .br принимающим
  // brotli (рантайм жмётся вчетверо), пути неизменны → кэш навсегда.
  const ORT_DIR = join(process.cwd(), 'gtcrn')
  if (!existsSync(ORT_DIR)) mkdirSync(ORT_DIR, { recursive: true })
  fastify.register(fastifyStatic, {
    root: ORT_DIR,
    prefix: '/gtcrn/',
    decorateReply: false,
    preCompressed: true,
    maxAge: 31536000000, // 365 дней
    immutable: true
  })

  // Наша модель шумоподавления («Умное»). Раздаётся отдельно от /gtcrn/, хотя рантайм
  // onnxruntime воркер берёт именно оттуда: сама модель тяжёлая (33 МБ) и меняется от
  // релиза к релизу, а рантайм — нет. Папка вне git, кладётся деплоем.
  const SMARTNET_DIR = join(process.cwd(), 'smartnet')
  if (!existsSync(SMARTNET_DIR)) mkdirSync(SMARTNET_DIR, { recursive: true })
  fastify.register(fastifyStatic, {
    root: SMARTNET_DIR,
    prefix: '/smartnet/',
    decorateReply: false,
    preCompressed: true,
    maxAge: 31536000000, // 365 дней
    immutable: true
  })

  // В собранном виде отдаём веб-клиент (client/dist) прямо с сервера —
  // тогда всё приложение доступно по одному адресу (удобно для туннеля/хостинга).
  const clientDist = join(process.cwd(), '..', 'client', 'dist')
  if (existsSync(clientDist)) {
    fastify.register(fastifyStatic, {
      root: clientDist,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        // Хешированные ассеты (/assets/index-<hash>.js|css) неизменяемы → кэшируем навсегда.
        // index.html и остальное — no-cache, чтобы после деплоя сразу подхватывался свежий билд.
        if (/[\\/]assets[\\/]/.test(filePath)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable')
        } else {
          res.header('Cache-Control', 'no-cache')
        }
      }
    })
    fastify.log.info(`📦 отдаю веб-клиент из ${clientDist}`)
  }

  // Socket.IO на том же HTTP-сервере + вся логика чата в реальном времени.
  // Тот же allowlist origin'ов, что и у HTTP CORS выше (handshake — обычный HTTP-запрос).
  const io = new Server(fastify.server, {
    cors: {
      origin: (origin, cb) => cb(null, originAllowed(origin ?? undefined))
    }
  })
  setupSocket(io)

  return fastify
}
