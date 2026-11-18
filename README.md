# TarnVeil

Мессенджер для сообществ, личных сообщений и голосовых комнат на Windows, Android и в браузере.

## Стек

| Часть | Технологии |
|-------|-----------|
| Клиент (десктоп) | Electron; параллельная Tauri 2 Beta + React + Vite + TypeScript |
| Клиент (Android) | Capacitor (тот же React-код) |
| Сервер | Node.js + Fastify + Socket.IO + TypeScript |
| Реальное время | Socket.IO (WebSocket) + TarnMedia (свой WebRTC SFU для голоса/видео) |
| База данных | PostgreSQL 16 + Prisma |
| Уведомления | Firebase Cloud Messaging |
| Шифрование | AES-256-GCM at-rest для обычных чатов; E2EE (ECDH P-256 → AES-GCM) для секретных чатов |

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
├─ tarnmedia/     свой WebRTC SFU на Go (зеркалится в публичный репозиторий)
└─ package.json   общие команды
```

## TarnMedia (SFU)

Код лежит в `tarnmedia/` и правится здесь же. Наружу он уезжает односторонним
зеркалом: `bash scripts/mirror-tarnmedia.sh` (см. комментарий в скрипте).
Публичный README рассчитан на стороннего читателя, поэтому специфика TarnVeil
описана тут:

- **Браузерный смоук-тест.** `client/test/tarnmedia-smoke.html` гоняет тот же
  `TarnMediaTransport`, что и приложение, подменяя физические устройства
  детерминированными Web Audio и canvas-дорожками — две вкладки проверяют звук,
  камеру и демонстрацию экрана без диалогов разрешений. Только короткоживущие
  локальные токены; в прод-сборку Vite страница не входит.
- **Локальный прогон с приложением.** Одинаковый `TARNMEDIA_JWT_SECRET` в
  `server/.env` и в TarnMedia, затем `TARNMEDIA_PUBLIC_URL=ws://127.0.0.1:8088/v1/ws`,
  запустить TarnMedia, сервер и два клиента. Без coturn — `TARNMEDIA_TURN_URLS`
  оставить пустым.
- **Прод.** `deploy/deploy.sh` из Git Bash: прогоняет тесты, кросс-компилирует
  SFU, ставит бинарник, перезапускает оба сервиса и проверяет публичный
  `/media-sfu/health`. Переменные окружения раскладывает `deploy/tarnmedia-setup.sh`.
  Откат — деплой прежней проверенной сборки.
- **Сеть.** `TARNMEDIA_TURN_URLS` перечисляет пути, которые клиенту доступны
  для медиа: `turn:` (UDP/TCP 3478), `turns:` (TLS) и `stun:`. STUN нужен, чтобы
  соединение с SFU шло напрямую, минуя relay TURN'а: прямой путь переживает
  сети, где режут именно TURN. TURN-over-TLS поднимается на отдельном порту
  (Caddy держит 443 под HTTPS) и включается, если Caddy уже получил сертификат
  для домена; без сертификата скрипт оставляет только UDP/TCP.
- **Перед продом** проверить звонок между двумя физическими устройствами в разных
  сетях, включая fallback на TURN. Клиент пишет в консоль выбранный ICE-путь
  (`srflx/udp`, `relay/tcp` и т.п.) и добавляет его в сообщение об обрыве — по
  нему видно, что именно режет сеть.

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

Собрать основной NSIS-установщик для Windows на Tauri:

```bash
npm --prefix client run dist:tauri
```

Сборка появляется в `client/src-tauri/target/release/bundle/nsis/`. Tauri использует
отдельный идентификатор `ru.tarnveil.tauri`, поэтому во время миграции он может быть
установлен рядом с прежней Electron-версией.

Обновления Electron, Tauri и Android direct получают пакеты из GitHub Releases.
Установщики, хэши и подписанные манифесты публикуются вместе через
`npm --prefix client run release:github`. [Порядок выпуска и переход со старых версий](docs/github-updates.md).
Tauri сохраняет обязательную подпись Ed25519. Приватный ключ E2EE в Tauri
шифруется DPAPI (`src-tauri/src/secure.rs`) — как safeStorage в Electron.
