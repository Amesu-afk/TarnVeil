// Главный процесс Electron — создаёт окно приложения.
// Это обычный Node-процесс (CommonJS), поэтому файл с расширением .cjs.
const { app, BrowserWindow, session, shell } = require('electron')
const path = require('path')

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
      nodeIntegration: false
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
