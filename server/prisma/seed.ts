// Наполнение БД демо-данными для разработки.
// Запуск: npm run db:seed  (идемпотентно — можно гонять повторно)
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

async function main() {
  // Системный пользователь — владелец демо-сервера.
  // passwordHash здесь заглушка: войти под ним нельзя, он нужен лишь как владелец.
  const system = await prisma.user.upsert({
    where: { username: 'system' },
    update: {},
    create: { username: 'system', usernameLower: 'system', passwordHash: 'seed-placeholder' }
  })

  // Демо-сервер с фиксированным id, чтобы повторный сид не плодил дубли.
  const server = await prisma.server.upsert({
    where: { id: 'demo-server' },
    update: {},
    create: { id: 'demo-server', name: 'Мой первый сервер', ownerId: system.id }
  })

  const general = await prisma.channel.upsert({
    where: { id: 'demo-general' },
    update: {},
    create: { id: 'demo-general', name: 'общий', serverId: server.id }
  })

  await prisma.channel.upsert({
    where: { id: 'demo-random' },
    update: {},
    create: { id: 'demo-random', name: 'random', serverId: server.id }
  })

  // Приветственное сообщение — только если канал пустой.
  const count = await prisma.message.count({ where: { channelId: general.id } })
  if (count === 0) {
    await prisma.message.create({
      data: {
        content: 'Добро пожаловать в TarnVeil! 👋',
        channelId: general.id,
        authorId: system.id
      }
    })
  }

  console.log('✅ Сид выполнен: демо-сервер, каналы «общий» и «random», приветствие.')
}

main()
  .then(async () => {
    await prisma.$disconnect()
  })
  .catch(async (e) => {
    console.error('❌ Ошибка сида:', e)
    await prisma.$disconnect()
    process.exit(1)
  })
