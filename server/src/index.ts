import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import { Server } from 'socket.io'
import { authRoutes } from './routes/auth'
import { dataRoutes } from './routes/data'
import { livekitRoutes } from './routes/livekit'
import { uploadRoutes, UPLOAD_DIR } from './routes/upload'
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
import { setupSocket } from './socket'
import { startUploadCleanup } from './lib/uploadCleanup'
import fastifyStatic from '@fastify/static'
import multipart from '@fastify/multipart'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { existsSync, mkdirSync } from 'fs'

const PORT = Number(process.env.PORT) || 3001

// Логи только warn+ (не пишем каждый запрос на диск — на медленном диске это лишняя нагрузка).
// trustProxy: за обратным прокси (Caddy) реальный IP клиента приходит в X-Forwarded-For.
// Без него rate-limit видел бы всех как 127.0.0.1 (один общий лимит на всех пользователей).
const fastify = Fastify({ logger: { level: 'warn' }, trustProxy: true })

// Security-заголовки (X-Frame-Options против кликджекинга, nosniff, Referrer-Policy и пр.).
// CSP и CORP отключаем намеренно: строгая CSP сломала бы LiveKit/blob/inline-стили, а CORP
// (=same-origin) — загрузку картинок/файлов из Electron-рендерера (у него другой origin).
// Это безопасный, не ломающий приложение набор заголовков; строгую CSP можно добавить позже.
fastify.register(helmet, {
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: false,
  crossOriginEmbedderPolicy: false
})

// Ограничение частоты запросов: глобальный потолок (анти-DoS). Жёсткие лимиты на /auth/*
// заданы прямо в роутах (анти-брутфорс). Ключ — IP клиента (см. trustProxy выше).
fastify.register(rateLimit, {
  global: true,
  max: 600,
  timeWindow: '1 minute'
})

// CORS — dev-клиент на :5173 ходит к API на :3001, поэтому нужны не только GET/POST,
// но и PATCH/DELETE/OPTIONS для настроек сообществ, удаления и прочих мутаций.
fastify.register(cors, {
  origin: true,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
})

// Загрузка файлов (вложения в чат): один файл за раз, максимум 10 МБ.
// throwFileSizeLimit: false — при превышении поток обрезается (truncated), без исключения.
fastify.register(multipart, {
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  throwFileSizeLimit: false
})

// HTTP-роуты
fastify.get('/health', async () => ({ status: 'ok', service: 'tarnveil-server' }))
fastify.register(authRoutes) // /auth/register, /auth/login, /auth/me
fastify.register(dataRoutes) // /servers, /channels/:id/messages
fastify.register(livekitRoutes) // /livekit/token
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

// Раздаём загруженные вложения по /uploads/<имя>. Папка должна существовать до регистрации.
// nosniff + Content-Disposition:attachment для не-картинок — чтобы загруженный HTML/SVG
// не исполнялся как страница с нашего origin.
if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif']
fastify.register(fastifyStatic, {
  root: UPLOAD_DIR,
  prefix: '/uploads/',
  decorateReply: false,
  // Имена файлов случайные и не переиспользуются → кэшируем надолго (мгновенный повторный показ).
  // Задаём через опции плагина, иначе его встроенный cacheControl перебивает ручной заголовок.
  maxAge: 31536000000, // 365 дней в мс → Cache-Control: max-age=31536000
  immutable: true,
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const isImage = IMAGE_EXTS.some((e) => filePath.toLowerCase().endsWith(e))
    if (!isImage) res.setHeader('Content-Disposition', 'attachment')
  }
})

// Раздача Android-APK для скачивания прямо с сайта (кнопка в клиенте → /download/tarnveil.apk).
// Папка downloads/ — как uploads/: вне git, переживает редеплой (git archive её не трогает).
// no-cache, чтобы пользователи всегда получали свежий APK после пересборки.
const DOWNLOAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'downloads')
if (!existsSync(DOWNLOAD_DIR)) mkdirSync(DOWNLOAD_DIR, { recursive: true })
fastify.register(fastifyStatic, {
  root: DOWNLOAD_DIR,
  prefix: '/download/',
  decorateReply: false,
  cacheControl: false,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-cache')
  }
})

// В собранном виде отдаём веб-клиент (client/dist) прямо с сервера —
// тогда всё приложение доступно по одному адресу (удобно для туннеля/хостинга).
const clientDist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'dist')
if (existsSync(clientDist)) {
  fastify.register(fastifyStatic, {
    root: clientDist,
    cacheControl: false,
    setHeaders: (res, filePath) => {
      // Хешированные ассеты (/assets/index-<hash>.js|css) неизменяемы → кэшируем навсегда.
      // index.html и остальное — no-cache, чтобы после деплоя сразу подхватывался свежий билд.
      if (/[\\/]assets[\\/]/.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      } else {
        res.setHeader('Cache-Control', 'no-cache')
      }
    }
  })
  fastify.log.info(`📦 отдаю веб-клиент из ${clientDist}`)
}

// Socket.IO на том же HTTP-сервере + вся логика чата в реальном времени
const io = new Server(fastify.server, {
  cors: { origin: '*' }
})
setupSocket(io)

// Фоновая очистка неиспользуемых вложений (файлы без ссылок из БД) — раз в час.
startUploadCleanup(UPLOAD_DIR)

const start = async () => {
  try {
    await fastify.listen({ port: PORT, host: '127.0.0.1' })
    fastify.log.info(`🚀 TarnVeil server слушает на http://localhost:${PORT}`)
  } catch (err) {
    fastify.log.error(err)
    process.exit(1)
  }
}

start()
