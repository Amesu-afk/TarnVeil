# RuDiscord

Учебное desktop-приложение типа Discord.

## Стек

| Часть | Технологии |
|-------|-----------|
| Клиент (десктоп) | Electron + React + Vite + TypeScript |
| Сервер | Node.js + Fastify + Socket.IO + TypeScript |
| Реальное время | Socket.IO (WebSocket) |
| База данных | SQLite + Prisma *(добавим в Фазе 1)* |
| Голос | WebRTC P2P *(добавим в Фазе 3)* |

## Структура

```
RuDiscord_test/
├─ server/        бэкенд (API + Socket.IO)
│  └─ src/index.ts
├─ client/        десктоп-приложение
│  ├─ electron/   главный процесс Electron (окно)
│  └─ src/        React-интерфейс
└─ package.json   общие команды
```

## Запуск (разработка)

Один раз установить зависимости:

```bash
npm install
npm --prefix server install
npm --prefix client install
```

Запустить сервер и клиент вместе:

```bash
npm run dev
```

Откроется окно приложения. Сервер слушает на `http://localhost:3001`.

## Дорожная карта

- [x] **Фаза 0** — скелет: окно Electron + сервер + связь
- [ ] **Фаза 1** — аккаунты, серверы/каналы, текстовый чат в реальном времени
- [ ] **Фаза 2** — статусы онлайн, аватарки, UX
- [ ] **Фаза 3** — голосовые каналы (WebRTC)
