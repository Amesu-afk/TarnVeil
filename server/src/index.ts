import 'dotenv/config'
import { buildApp } from './app'
import { UPLOAD_DIR } from './routes/upload'
import { startUploadCleanup } from './lib/uploadCleanup'
import { startSessionSweep } from './lib/sessions'
import { startEventReminders } from './lib/eventReminders'
import { startQrTicketSweep } from './routes/qrLogin'
import { startRetentionSweep } from './lib/retention'

const PORT = Number(process.env.PORT) || 3001

const start = async () => {
  try {
    const fastify = await buildApp()

    // Фоновая очистка неиспользуемых вложений (файлы без ссылок из БД) — раз в час.
    // Только у реального процесса — buildApp() сам её не запускает, иначе каждый
    // тестовый вызов buildApp() плодил бы ещё один фоновый интервал.
    startUploadCleanup(UPLOAD_DIR)
    // Тем же правилом: строки сессий, чьи токены давно протухли, чистим только в
    // реальном процессе.
    startSessionSweep()
    // Одноразовые тикеты QR-входа: подтверждённые и протухшие не должны копиться.
    startQrTicketSweep()
    // Старые журнальные строки (оповещения безопасности) чистим раз в сутки.
    startRetentionSweep()
    // Напоминания о событиях сообществ (за 15 минут до начала) — тоже только в реальном
    // процессе, иначе каждый buildApp() в тестах заводил бы свой планировщик.
    startEventReminders()

    await fastify.listen({ port: PORT, host: '127.0.0.1' })
    fastify.log.info(`🚀 TarnVeil server слушает на http://localhost:${PORT}`)
  } catch (err) {
    console.error(err)
    process.exit(1)
  }
}

void start()
