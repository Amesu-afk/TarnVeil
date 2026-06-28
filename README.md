# TarnVeil

Учебное приложение типа Discord (desktop + Android).

## Стек

| Часть | Технологии |
|-------|-----------|
| Клиент (десктоп) | Electron + React + Vite + TypeScript |
| Клиент (Android) | Capacitor (тот же React-код) |
| Сервер | Node.js + Fastify + Socket.IO + TypeScript |
| Реальное время | Socket.IO (WebSocket) + LiveKit (голос/видео) |
| База данных | SQLite + Prisma |
| Уведомления | Firebase Cloud Messaging |
| E2EE | AES-256-GCM для личных сообщений |

## Структура

```
TarnVeil/
├─ server/        бэкенд (API + Socket.IO + Prisma)
│  └─ src/index.ts
├─ client/        десктоп/мобильное приложение
│  ├─ electron/   главный процесс Electron (окно)
│  ├─ android/    Capacitor-обёртка для APK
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
