# TarnVeil

Учебное приложение типа Discord (desktop + Android).

## Стек

| Часть | Технологии |
|-------|-----------|
| Клиент (десктоп) | Electron; параллельная Tauri 2 Beta + React + Vite + TypeScript |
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
│  ├─ src-tauri/  лёгкая Tauri-оболочка для поэтапной замены Electron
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

## Tauri Beta (Windows)

Tauri пока работает параллельно с Electron: существующая Windows-сборка не удалена.
Для разработки требуются Rust (`rustup`), Visual Studio Build Tools с workload
`Desktop development with C++` и WebView2 Runtime.

Запустить Tauri с Vite hot reload:

```bash
npm --prefix client run dev:tauri
```

Собрать отдельный NSIS-установщик `TarnVeil Tauri Beta`:

```bash
npm --prefix client run dist:tauri
```

Сборка появляется в `client/src-tauri/target/release/bundle/nsis/`. На этом этапе
Tauri использует отдельный идентификатор `ru.tarnveil.tauri`, поэтому Beta может быть
установлена рядом с основной Electron-версией.

Автообновление Tauri работает через тот же манифест `client/public/desktop-release.json`
(секция `tauri`): Rust качает exe только с прод-домена, сверяет SHA-256 из манифеста и
запускает установщик. Хэши в манифест пишет `scripts/gen-desktop-hashes.cjs` в конце
`dist:tauri`/`dist:win`; свежий exe после релиза класть на сервер в
`/opt/voxgrid/server/downloads/tarnveil-tauri-setup.exe`. Приватный ключ E2EE в Tauri
шифруется DPAPI (`src-tauri/src/secure.rs`) — как safeStorage в Electron.
