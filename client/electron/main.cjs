// Главный процесс Electron — создаёт окно приложения.
// Это обычный Node-процесс (CommonJS), поэтому файл с расширением .cjs.
const { app, BrowserWindow, session, shell, ipcMain, safeStorage, net, desktopCapturer, screen } = require('electron')
const path = require('path')
const fs = require('fs')

// Единственный хост, с которого разрешено скачивать обновления (тот же PROD_API,
// что и на клиенте) — рендерер передаёт URL, и без этой проверки скомпрометированная
// страница могла бы попросить главный процесс скачать и запустить произвольный exe.
const UPDATE_HOST = 'tarnveil.ru'

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 800,
    minHeight: 560,
    backgroundColor: '#313338',
    title: 'TarnVeil',
    webPreferences: {
      // Безопасные настройки по умолчанию:
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  })

  if (!app.isPackaged) {
    // Режим разработки: грузим страницу с Vite dev-сервера (горячая перезагрузка)
    win.loadURL('http://127.0.0.1:5173')
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    // Собранное приложение: грузим готовые статические файлы
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // Внешние ссылки из сообщений (target=_blank / window.open) открываем в системном
  // браузере, а не во встроенном окне Electron (которому выданы права на медиа).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  // Не даём окну уйти с приложения на внешний адрес (если ссылка откроется в самом фрейме).
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = url.startsWith('file://') || (!app.isPackaged && url.startsWith('http://127.0.0.1:5173'))
    if (!allowed) {
      e.preventDefault()
      if (url.startsWith('http')) shell.openExternal(url)
    }
  })
}

// Electron готов — открываем окно
app.whenReady().then(() => {
  // Разрешаем доступ к микрофону (для голосовых каналов). Для учебного приложения — разрешаем всё.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    // Разрешаем только микрофон/камеру (для голосовых и видеозвонков). Остальное запрещаем.
    callback(permission === 'media')
  })

  // Демонстрация экрана: в Electron getDisplayMedia() без этого хендлера отклоняется
  // (браузерный пикер Chrome здесь недоступен — источник надо выдать самим).
  // Отдаём основной экран; выбор конкретного окна можно добавить позже своим UI.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        if (sources.length === 0) return callback({})
        const primary = screen.getPrimaryDisplay()
        const match = sources.find((s) => Number(s.display_id) === primary.id) || sources[0]
        callback({ video: match })
      })
      .catch(() => callback({}))
  })

  createWindow()

  // macOS: пересоздать окно по клику на иконку в доке
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Закрыть приложение, когда закрыты все окна (кроме macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// IPC-обработчики безопасного шифрования ключей (safeStorage)
ipcMain.handle('safe-encrypt', async (event, plaintext) => {
  try {
    if (!safeStorage.isEncryptionAvailable()) return plaintext
    const encryptedBuffer = safeStorage.encryptString(plaintext)
    return encryptedBuffer.toString('base64')
  } catch (err) {
    return plaintext
  }
})

ipcMain.handle('safe-decrypt', async (event, ciphertextB64) => {
  try {
    if (!safeStorage.isEncryptionAvailable()) return ciphertextB64
    const encryptedBuffer = Buffer.from(ciphertextB64, 'base64')
    return safeStorage.decryptString(encryptedBuffer)
  } catch (err) {
    return ciphertextB64
  }
})

ipcMain.handle('safe-is-available', async () => {
  return safeStorage.isEncryptionAvailable()
})

// ===== Обновление приложения (проверка версии — на странице, установка — здесь) =====

// Версия приложения из package.json (в упакованном виде — версия установленной сборки).
// Рендереру самому её не узнать: страница «не знает», каким exe она открыта.
ipcMain.handle('app-get-version', () => app.getVersion())

// Скачать установщик во временную папку и запустить. Качает главный процесс: у страницы
// (file://) нет ни прав писать на диск, ни возможности запустить exe. Прогресс шлём
// рендереру событиями update-download-progress — модалка рисует полосу загрузки.
ipcMain.handle('update-download-install', async (event, url) => {
  let target
  try {
    target = new URL(String(url))
  } catch {
    throw new Error('Некорректный адрес обновления')
  }
  if (target.protocol !== 'https:' || target.hostname !== UPDATE_HOST) {
    throw new Error(`Обновления разрешены только с ${UPDATE_HOST}`)
  }

  const installerPath = path.join(app.getPath('temp'), 'tarnveil-setup.exe')
  await new Promise((resolve, reject) => {
    const request = net.request(target.toString())
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`Сервер обновлений вернул ${response.statusCode}`))
        return
      }
      const rawLength = response.headers['content-length']
      const totalBytes = Number(Array.isArray(rawLength) ? rawLength[0] : rawLength ?? 0) || 0
      let bytesDownloaded = 0
      const out = fs.createWriteStream(installerPath)
      out.on('error', reject)
      response.on('data', (chunk) => {
        bytesDownloaded += chunk.length
        out.write(chunk)
        if (!event.sender.isDestroyed()) {
          event.sender.send('update-download-progress', {
            percent: totalBytes ? Math.round((bytesDownloaded / totalBytes) * 100) : 0,
            bytesDownloaded,
            totalBytes
          })
        }
      })
      response.on('end', () => out.end(resolve))
      response.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })

  const openError = await shell.openPath(installerPath)
  if (openError) throw new Error(openError)
  // Установщик запущен — закрываем приложение, иначе он не сможет перезаписать наши файлы.
  // Небольшая пауза, чтобы ответ этого invoke успел долететь до рендерера.
  setTimeout(() => app.quit(), 800)
})
