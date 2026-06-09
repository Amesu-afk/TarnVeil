import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { Server } from 'socket.io'
import { authRoutes } from './routes/auth'
import { dataRoutes } from './routes/data'
import { livekitRoutes } from './routes/livekit'
import { setupSocket } from './socket'
import fastifyStatic from '@fastify/static'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { existsSync } from 'fs'

const PORT = Number(process.env.PORT) || 3001

const fastify = Fastify({ logger: true })

// CORS — чтобы рендерер Electron (другой origin) мог обращаться к HTTP API
fastify.register(cors, { origin: true })

// HTTP-роуты
fastify.get('/health', async () => ({ status: 'ok', service: 'rudiscord-server' }))
fastify.register(authRoutes) // /auth/register, /auth/login, /auth/me
fastify.register(dataRoutes) // /servers, /channels/:id/messages
fastify.register(livekitRoutes) // /livekit/token

// В собранном виде отдаём веб-клиент (client/dist) прямо с сервера —
// тогда всё приложение доступно по одному адресу (удобно для туннеля/хостинга).
const clientDist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'dist')
if (existsSync(clientDist)) {
  fastify.register(fastifyStatic, { root: clientDist })
  fastify.log.info(`📦 отдаю веб-клиент из ${clientDist}`)
}

// Socket.IO на том же HTTP-сервере + вся логика чата в реальном времени
const io = new Server(fastify.server, {
  cors: { origin: '*' }
})
setupSocket(io)

const start = async () => {
  try {
    await fastify.listen({ port: PORT, host: '127.0.0.1' })
    fastify.log.info(`🚀 RuDiscord server слушает на http://localhost:${PORT}`)
  } catch (err) {
    fastify.log.error(err)
    process.exit(1)
  }
}

start()
