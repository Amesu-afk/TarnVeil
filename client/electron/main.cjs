// Главный процесс Electron — создаёт окно приложения.
// Это обычный Node-процесс (CommonJS), поэтому файл с расширением .cjs.
const { app, BrowserWindow, session, shell, ipcMain, safeStorage, desktopCapturer, screen } = require('electron')
const crypto = require('crypto')
const https = require('https')
const path = require('path')
const fs = require('fs')

const NOISE_DATASET_ROOT = 'E:\\TarnVeil_GTCRN_Training\\smartnet\\real-noise'
const NOISE_DATASET_CATEGORIES = new Set(['mouse', 'keyboard', 'breath', 'room'])

function requireNoiseDatasetCategory(value) {
  if (typeof value !== 'string' || !NOISE_DATASET_CATEGORIES.has(value)) {
    throw new Error('Неизвестная категория обучающего шума')
  }
  return value
}

async function ensureNoiseDatasetRoot() {
  if (!fs.existsSync('E:\\')) throw new Error('Диск E: недоступен — подключите его и попробуйте снова')
  await fs.promises.mkdir(NOISE_DATASET_ROOT, { recursive: true })
  return NOISE_DATASET_ROOT
}

async function noiseDatasetStatus() {
  const root = await ensureNoiseDatasetRoot()
  const counts = { mouse: 0, keyboard: 0, breath: 0, room: 0 }
  await Promise.all([...NOISE_DATASET_CATEGORIES].map(async (category) => {
    const categoryDir = path.join(root, category)
    const entries = await fs.promises.readdir(categoryDir, { withFileTypes: true }).catch((error) => {
      if (error && error.code === 'ENOENT') return []
      throw error
    })
    counts[category] = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.wav')).length
  }))
  return { root, counts }
}

function requireWavBytes(value) {
  const bytes = Buffer.isBuffer(value)
    ? value
    : value instanceof ArrayBuffer
      ? Buffer.from(value)
      : ArrayBuffer.isView(value)
        ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
        : null
  if (!bytes || bytes.length < 44 || bytes.length > 32 * 1024 * 1024) {
    throw new Error('Некорректный размер WAV-записи')
  }
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Запись не является WAV-файлом')
  }
  return bytes
}

function safeNoiseMetadata(value) {
  const source = value && typeof value === 'object' ? value : {}
  const finite = (key, fallback = 0) => Number.isFinite(Number(source[key])) ? Number(source[key]) : fallback
  const optionalBoolean = (key) => typeof source[key] === 'boolean' ? source[key] : null
  return {
    sampleRate: Math.round(finite('sampleRate', 48000)),
    durationMs: Math.round(finite('durationMs')),
    peak: finite('peak'),
    rms: finite('rms'),
    echoCancellation: optionalBoolean('echoCancellation'),
    noiseSuppression: optionalBoolean('noiseSuppression'),
    autoGainControl: optionalBoolean('autoGainControl'),
  }
}

// Единственный хост, с которого разрешено скачивать обновления (тот же PROD_API,
// что и на клиенте) — рендерер передаёт URL, и без этой проверки скомпрометированная
// страница могла бы попросить главный процесс скачать и запустить произвольный exe.
const UPDATE_HOST = 'tarnveil.ru'

function requireTrustedUpdateUrl(value) {
  let target
  try {
    target = value instanceof URL ? value : new URL(String(value))
  } catch {
    throw new Error('Invalid update URL')
  }
  if (target.protocol !== 'https:' || target.hostname.toLowerCase() !== UPDATE_HOST || (target.port && target.port !== '443')) {
    throw new Error(`Updates are allowed only from ${UPDATE_HOST}`)
  }
  return target
}

function requireSha256(value) {
  const hash = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('A valid SHA-256 is required for an update')
  return hash
}

function downloadUpdate(target, installerPath, event, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const request = https.get(target, (response) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        if (redirectsLeft <= 0) {
          reject(new Error('Too many update download redirects'))
          return
        }
        let redirected
        try {
          redirected = requireTrustedUpdateUrl(new URL(response.headers.location, target))
        } catch (error) {
          reject(error)
          return
        }
        downloadUpdate(redirected, installerPath, event, redirectsLeft - 1).then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        reject(new Error(`Update server returned ${status}`))
        return
      }

      const rawLength = response.headers['content-length']
      const totalBytes = Number(Array.isArray(rawLength) ? rawLength[0] : rawLength ?? 0) || 0
      let bytesDownloaded = 0
      const hash = crypto.createHash('sha256')
      const out = fs.createWriteStream(installerPath, { flags: 'wx' })
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        out.destroy()
        reject(error)
      }

      out.on('error', fail)
      response.on('error', fail)
      response.on('data', (chunk) => {
        bytesDownloaded += chunk.length
        hash.update(chunk)
        if (!event.sender.isDestroyed()) {
          event.sender.send('update-download-progress', {
            percent: totalBytes ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100)) : 0,
            bytesDownloaded,
            totalBytes
          })
        }
      })
      out.on('finish', () => {
        out.close((error) => {
          if (error) return fail(error)
          if (settled) return
          settled = true
          resolve({ sha256: hash.digest('hex'), bytesDownloaded })
        })
      })
      response.pipe(out)
    })
    request.setTimeout(60_000, () => request.destroy(new Error('Update download timed out')))
    request.on('error', reject)
  })
}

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
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => {
          if (sources.length === 0) return callback({})
          const primary = screen.getPrimaryDisplay()
          const match = sources.find((s) => Number(s.display_id) === primary.id) || sources[0]
          // Звук системы (Windows/loopback): в браузере его отдаёт сам пикер Chrome,
          // а здесь пикера нет — звук выдаём мы, и только если его действительно
          // попросили. 'loopback', а не 'loopbackWithMute': тот глушит колонки того,
          // кто показывает, и человек перестаёт слышать собственный ролик.
          const audio = request.audioRequested && process.platform === 'win32' ? 'loopback' : undefined
          callback(audio ? { video: match, audio } : { video: match })
        })
        .catch(() => callback({}))
    }
  )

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
  } catch {
    return plaintext
  }
})

ipcMain.handle('safe-decrypt', async (event, ciphertextB64) => {
  try {
    if (!safeStorage.isEncryptionAvailable()) return ciphertextB64
    const encryptedBuffer = Buffer.from(ciphertextB64, 'base64')
    return safeStorage.decryptString(encryptedBuffer)
  } catch {
    return ciphertextB64
  }
})

ipcMain.handle('safe-is-available', async () => {
  return safeStorage.isEncryptionAvailable()
})

// ===== Локальные необработанные шумы для следующего этапа SmartNet =====
ipcMain.handle('noise-dataset-status', () => noiseDatasetStatus())

ipcMain.handle('noise-dataset-save', async (_event, categoryValue, wavValue, metadataValue) => {
  const category = requireNoiseDatasetCategory(categoryValue)
  const wav = requireWavBytes(wavValue)
  const metadata = safeNoiseMetadata(metadataValue)
  if (metadata.durationMs < 2000 || metadata.durationMs > 60_000) {
    throw new Error('Допустимая длина записи — от 2 до 60 секунд')
  }

  const root = await ensureNoiseDatasetRoot()
  const categoryDir = path.join(root, category)
  await fs.promises.mkdir(categoryDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const nonce = crypto.randomBytes(4).toString('hex')
  const baseName = `${category}-${stamp}-${nonce}`
  const filePath = path.join(categoryDir, `${baseName}.wav`)
  const metadataPath = path.join(categoryDir, `${baseName}.json`)
  await fs.promises.writeFile(filePath, wav, { flag: 'wx' })
  try {
    await fs.promises.writeFile(metadataPath, JSON.stringify({
      category,
      capturedAt: new Date().toISOString(),
      rawCaptureRequested: true,
      ...metadata,
    }, null, 2), { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    await fs.promises.rm(filePath, { force: true }).catch(() => {})
    throw error
  }
  const status = await noiseDatasetStatus()
  return { ...status, filePath }
})

ipcMain.handle('noise-dataset-open-folder', async () => {
  const root = await ensureNoiseDatasetRoot()
  const openError = await shell.openPath(root)
  if (openError) throw new Error(openError)
  return root
})

// ===== Обновление приложения (проверка версии — на странице, установка — здесь) =====

// Версия приложения из package.json (в упакованном виде — версия установленной сборки).
// Рендереру самому её не узнать: страница «не знает», каким exe она открыта.
ipcMain.handle('app-get-version', () => app.getVersion())

// Скачать установщик во временную папку и запустить. Качает главный процесс: у страницы
// (file://) нет ни прав писать на диск, ни возможности запустить exe. Прогресс шлём
// рендереру событиями update-download-progress — модалка рисует полосу загрузки.
ipcMain.handle('update-download-install', async (event, url, expectedSha256) => {
  const target = requireTrustedUpdateUrl(url)
  const sha256 = requireSha256(expectedSha256)
  const downloadDir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'tarnveil-update-'))
  const installerPath = path.join(downloadDir, 'tarnveil-setup.exe')
  try {
    const downloaded = await downloadUpdate(target, installerPath, event)
    if (!crypto.timingSafeEqual(Buffer.from(downloaded.sha256, 'hex'), Buffer.from(sha256, 'hex'))) {
      throw new Error('Контрольная сумма установщика не совпала — обновление отменено')
    }
  } catch (error) {
    await fs.promises.rm(downloadDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }

  const openError = await shell.openPath(installerPath)
  if (openError) throw new Error(openError)
  // Установщик запущен — закрываем приложение, иначе он не сможет перезаписать наши файлы.
  // Небольшая пауза, чтобы ответ этого invoke успел долететь до рендерера.
  setTimeout(() => app.quit(), 800)
})
