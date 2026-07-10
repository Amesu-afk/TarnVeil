import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import {
  hashPassword,
  verifyPassword,
  signToken,
  isAdmin,
  usernameError,
  passwordError,
  issueMediaToken
} from '../lib/auth'
import { acceptUploadUrl } from '../lib/attachment'
import { banActive, banMessage } from '../lib/ban'
import { requireActiveUser } from '../lib/requireActiveUser'
import { disconnectUserStaleSockets } from '../lib/realtime'

interface AuthBody {
  username?: string
  password?: string
  displayName?: string
}

// Общий select для "текущий пользователь" — используется во всех эндпоинтах, которые
// возвращают обновлённого юзера (/me, смена ника/аватара/настроек уведомлений). Один и тот
// же набор полей везде обязателен: клиент кладёт ответ целиком поверх старого объекта
// (onUserUpdate не мёржит), так что если хоть один из этих роутов вернёт усечённый набор —
// остальные поля (например notify*) молча пропадут из состояния приложения.
const ME_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  notifyDm: true,
  notifyMention: true,
  notifyCall: true,
  dndEnabled: true
} as const

export async function authRoutes(app: FastifyInstance) {
  // Регистрация нового пользователя (строгий лимит — против спам-регистраций)
  app.post('/auth/register', { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const { username, password, displayName } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })
    const uErr = usernameError(username)
    if (uErr) return reply.code(400).send({ error: uErr })
    const pErr = passwordError(password)
    if (pErr) return reply.code(400).send({ error: pErr })
    const cleanUsername = username.trim()
    const dn = (displayName ?? '').trim().slice(0, 32) || null

    // Имя занято — проверяем БЕЗ учёта регистра. Иначе «Amesu1» и «amesu1» были бы
    // разными записями (в SQLite уникальность регистрозависима), и кто-то мог бы
    // зарегистрировать админский логин в другом регистре и получить права —
    // isAdmin() сравнивает имя в нижнем регистре. Регистраций мало и они под rate-limit,
    // поэтому скан всех имён тут допустим (при росте — отдельная нормализованная колонка).
    const lower = cleanUsername.toLowerCase()
    const all = await prisma.user.findMany({ select: { username: true } })
    if (all.some((u) => u.username.toLowerCase() === lower)) {
      return reply.code(409).send({ error: 'Это имя уже занято' })
    }

    const user = await prisma.user.create({
      data: { username: cleanUsername, displayName: dn, passwordHash: await hashPassword(password) }
    })

    const token = signToken({ userId: user.id, username: user.username, sessionVersion: user.sessionVersion })
    return reply.code(201).send({
      token,
      // Подпись для просмотра файлов /uploads/ (в <img> нельзя передать Authorization)
      mediaToken: issueMediaToken(user.id, user.sessionVersion),
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        isAdmin: isAdmin({ username: user.username })
      }
    })
  })

  // Вход существующего пользователя (лимит — против перебора пароля)
  app.post('/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { username, password } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })

    const user = await prisma.user.findUnique({ where: { username } })
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'Неверное имя или пароль' })
    }
    // Забаненному вход закрыт (с причиной/сроком)
    if (banActive(user)) return reply.code(403).send({ error: banMessage(user), code: 'banned' })

    const token = signToken({ userId: user.id, username: user.username, sessionVersion: user.sessionVersion })
    return reply.send({
      token,
      mediaToken: issueMediaToken(user.id, user.sessionVersion),
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        isAdmin: isAdmin({ username: user.username })
      }
    })
  })

  // «Кто я» — фронт зовёт при старте, чтобы понять, авторизован ли пользователь
  app.get('/auth/me', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const u = await prisma.user.findUnique({
      where: { id: user.userId },
      select: ME_SELECT
    })
    if (!u) return reply.code(401).send({ error: 'Не авторизован' })
    return reply.send({
      user: { ...u, isAdmin: isAdmin(u) },
      mediaToken: issueMediaToken(user.userId, user.sessionVersion)
    })
  })

  // Свежий медиа-токен для /uploads/ — клиент периодически обновляет его в фоне
  // (сам токен живёт 12–24 часа, см. issueMediaToken).
  app.get('/auth/media-token', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    return reply.send({ mediaToken: issueMediaToken(user.userId, user.sessionVersion) })
  })

  // Смена своего пароля: нужен текущий пароль (подтверждение) + новый.
  app.post('/auth/change-password', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const active = await requireActiveUser(request, reply)
    if (!active) return

    const { currentPassword, newPassword } = (request.body ?? {}) as {
      currentPassword?: string
      newPassword?: string
    }
    if (!currentPassword || !newPassword) return reply.code(400).send({ error: 'Укажи текущий и новый пароль' })
    const npErr = passwordError(newPassword)
    if (npErr) return reply.code(400).send({ error: npErr })

    const user = await prisma.user.findUnique({ where: { id: active.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный текущий пароль' })
    }

    // sessionVersion++ отзывает все прежде выданные токены (другие устройства); этому же
    // устройству сразу выдаём свежий токен, чтобы оно не разлогинило само себя.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(newPassword), sessionVersion: { increment: 1 } }
    })
    // Уже открытые сокеты аутентифицированы отозванным токеном — иначе они пережили бы смену
    // пароля до конца соединения. Рвём только их (не свежие): это устройство переподключится
    // с новым токеном само (клиент пересоздаёт сокет при смене токена), остальные получат
    // разрыв и уйдут на экран входа при следующей проверке сессии.
    disconnectUserStaleSockets(updated.id, updated.sessionVersion)
    const token = signToken({ userId: updated.id, username: updated.username, sessionVersion: updated.sessionVersion })
    return reply.send({ ok: true, token })
  })

  // Сменить ник для отображения (логин не меняется)
  app.post('/auth/display-name', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { displayName } = (request.body ?? {}) as { displayName?: string }
    const dn = (displayName ?? '').trim().slice(0, 32) || null
    const u = await prisma.user.update({
      where: { id: user.userId },
      data: { displayName: dn },
      select: ME_SELECT
    })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Установить/убрать аватарку — принимает url уже загруженного файла из /uploads (пусто = убрать).
  // Новый url обязан нести подпись загрузки (?u= из ответа /upload) — нельзя поставить
  // аватаркой чужой файл, узнав его адрес (аватарки видны всем вошедшим).
  app.post('/auth/avatar', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { url } = (request.body ?? {}) as { url?: string | null }
    let avatarUrl: string | null = null
    if (typeof url === 'string' && url) {
      const current = await prisma.user.findUnique({ where: { id: user.userId }, select: { avatarUrl: true } })
      avatarUrl = acceptUploadUrl(url, user.userId, current?.avatarUrl ?? null)
      if (!avatarUrl) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
    }
    const u = await prisma.user.update({
      where: { id: user.userId },
      data: { avatarUrl },
      select: ME_SELECT
    })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Настройки push-уведомлений по категориям + общий "не беспокоить" (частичное обновление —
  // можно менять один тоггл за раз, не пересылая остальные).
  app.post('/auth/notification-prefs', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { notifyDm, notifyMention, notifyCall, dndEnabled } = (request.body ?? {}) as {
      notifyDm?: boolean
      notifyMention?: boolean
      notifyCall?: boolean
      dndEnabled?: boolean
    }
    const data: Record<string, boolean> = {}
    if (typeof notifyDm === 'boolean') data.notifyDm = notifyDm
    if (typeof notifyMention === 'boolean') data.notifyMention = notifyMention
    if (typeof notifyCall === 'boolean') data.notifyCall = notifyCall
    if (typeof dndEnabled === 'boolean') data.dndEnabled = dndEnabled
    const u = await prisma.user.update({ where: { id: user.userId }, data, select: ME_SELECT })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Удалить СВОЙ аккаунт со всеми данными (право пользователя на удаление — требование
  // магазинов приложений). Нужен текущий пароль (подтверждение). Порядок удаления как у
  // админского: сначала свои серверы (каскад уносит их каналы/сообщения/участников) и свои
  // сообщения в чужих серверах (у Message.author каскада нет), затем сам пользователь —
  // остальное (личка, дружбы, блокировки, жалобы, push-токены) уходит каскадом.
  app.post('/auth/delete', { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const active = await requireActiveUser(request, reply)
    if (!active) return
    const { password } = (request.body ?? {}) as { password?: string }
    if (!password) return reply.code(400).send({ error: 'Подтвердите паролем' })

    const user = await prisma.user.findUnique({ where: { id: active.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(password, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный пароль' })
    }

    await prisma.$transaction([
      prisma.server.deleteMany({ where: { ownerId: user.id } }),
      prisma.message.deleteMany({ where: { authorId: user.id } }),
      prisma.user.delete({ where: { id: user.id } })
    ])
    return reply.send({ ok: true })
  })
}
