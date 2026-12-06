// Главный процесс Electron — создаёт окно приложения.
// Это обычный Node-процесс (CommonJS), поэтому файл с расширением .cjs.
const { app, BrowserWindow, session, shell, ipcMain, safeStorage, desktopCapturer, screen, MessageChannelMain, utilityProcess } = require('electron')
const crypto = require('crypto')
const https = require('https')
const path = require('path')
const fs = require('fs')
const { verifyTauriSignature } = require('./minisign.cjs')
const { releaseAssetUrl, requireTrustedUpdateUrl } = require('./updateSource.cjs')
const { safeEncrypt, safeDecrypt } = require('./safeStorage.cjs')
const { registerSmartNetNative } = require('./smartnetNative.cjs')
const { fileURLToPath } = require('node:url')

// Единственный доверенный кадр — главное окно с нашим index.html. Им пользуются
// мосты SmartNet и хранилище ключей: sandbox-iframe или навигация на чужой file://
// не должны получать доступ к IPC с секретами.
// Дев-origin сверяем по origin после парсинга: префиксная проверка пропустила бы
// http://127.0.0.1:5173@evil.example/ как «доверенный».
function isDevRendererUrl(url) {
  try {
    return new URL(url).origin === 'http://127.0.0.1:5173'
  } catch {
    return false
  }
}

function isTrustedRenderer(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  const url = event.senderFrame.url
  if (!app.isPackaged && isDevRendererUrl(url)) return true
  try {
    return url.startsWith('file:') && fileURLToPath(url) === path.join(__dirname, '..', 'dist', 'index.html')
  } catch {
    return false
  }
}

registerSmartNetNative({ app, ipcMain, MessageChannelMain, utilityProcess,
  assets: app.isPackaged ? path.join(process.resourcesPath, 'smartnet-native') : path.join(__dirname, '..', 'smartnet-native-assets'),
  trusted: isTrustedRenderer
})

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

// GitHub hosts the signed metadata and installers. Only this repository and its
// own asset CDN redirects are trusted; the embedded signing key stays unchanged.
const DESKTOP_RELEASE_URL = new URL(releaseAssetUrl('desktop-release.json'))
const DESKTOP_RELEASE_SIGNATURE_URL = new URL(releaseAssetUrl('desktop-release.json.sig'))
const MAX_RELEASE_METADATA_BYTES = 1024 * 1024
let pendingElectronUpdate = null

function requireSha256(value) {
  const hash = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('A valid SHA-256 is required for an update')
  return hash
}

function isNewerVersion(candidate, installed) {
  const a = candidate.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = installed.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

function fetchTrustedUpdateBuffer(targetValue, redirectsLeft = 3, redirectedRequest = false) {
  const target = requireTrustedUpdateUrl(targetValue, redirectedRequest)
  return new Promise((resolve, reject) => {
    const request = https.get(target, (response) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        if (redirectsLeft <= 0) return reject(new Error('Too many update metadata redirects'))
        let redirected
        try {
          redirected = requireTrustedUpdateUrl(new URL(response.headers.location, target), true)
        } catch (error) {
          reject(error)
          return
        }
        fetchTrustedUpdateBuffer(redirected, redirectsLeft - 1, true).then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        reject(new Error(`Update server returned ${status}`))
        return
      }

      const declaredLength = Number(response.headers['content-length'] ?? 0) || 0
      if (declaredLength > MAX_RELEASE_METADATA_BYTES) {
        response.resume()
        reject(new Error('Update metadata is too large'))
        return
      }
      const chunks = []
      let length = 0
      response.on('data', (chunk) => {
        length += chunk.length
        if (length > MAX_RELEASE_METADATA_BYTES) {
          response.destroy(new Error('Update metadata is too large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => resolve(Buffer.concat(chunks)))
      response.on('error', reject)
    })
    request.setTimeout(15_000, () => request.destroy(new Error('Update metadata request timed out')))
    request.on('error', reject)
  })
}

function requireDesktopRelease(value) {
  if (!value || typeof value !== 'object') throw new Error('Invalid desktop release manifest')
  const version = typeof value.version === 'string' ? value.version.trim() : ''
  if (!/^\d+(\.\d+)*$/.test(version)) throw new Error('Invalid desktop release version')
  const downloadUrl = requireTrustedUpdateUrl(value.downloadUrl).toString()
  const sha256 = requireSha256(value.sha256)
  const notes = Array.isArray(value.notes)
    ? value.notes.filter((note) => typeof note === 'string' && note.trim()).slice(0, 50)
    : []
  return { version, downloadUrl, sha256, notes }
}

async function loadVerifiedDesktopRelease() {
  const [manifestBytes, signatureBytes] = await Promise.all([
    fetchTrustedUpdateBuffer(DESKTOP_RELEASE_URL),
    fetchTrustedUpdateBuffer(DESKTOP_RELEASE_SIGNATURE_URL),
  ])
  if (!verifyTauriSignature(manifestBytes, signatureBytes)) {
    throw new Error('Подпись манифеста обновления не совпала — обновление отменено')
  }
  let parsed
  try {
    parsed = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new Error('Не удалось прочитать подписанный манифест обновления')
  }
  return requireDesktopRelease(parsed)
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
          redirected = requireTrustedUpdateUrl(new URL(response.headers.location, target), true)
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
      // Keep audio workers scheduled when a call window is hidden or covered.
      backgroundThrottling: false,
      // Безопасные настройки по умолчанию:
      contextIsolation: true,
      nodeIntegration: false,
      // env не всегда переживает перезапуск рендерера, поэтому dev-флаг идёт
      // аргументом процесса — его читает preload перед публикацией моста.
      additionalArguments: app.isPackaged ? [] : ['--tarnveil-dev'],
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
  // file:// разрешён только для собственного index.html: любой другой локальный HTML
  // загрузился бы с привилегиями окна и активным preload (мост хранилища ключей).
  win.webContents.on('will-navigate', (e, url) => {
    const dev = !app.isPackaged && isDevRendererUrl(url)
    let ownApp = false
    try {
      ownApp = url.startsWith('file:') && fileURLToPath(url) === path.join(__dirname, '..', 'dist', 'index.html')
    } catch {
      // Не наш файл: ownApp остаётся false, присваивать то же значение незачем.
    }
    if (!dev && !ownApp) {
      e.preventDefault()
      if (url.startsWith('http')) shell.openExternal(url)
    }
  })
}

// Electron готов — открываем окно
app.whenReady().then(() => {
  // Разрешаем только доступ к микрофону и камере для звонков и голосовых каналов.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    // Разрешаем только микрофон/камеру (для голосовых и видеозвонков) и только
    // главному окну приложения. Остальное запрещаем.
    const frame = webContents.mainFrame
    const trusted = !!frame && isTrustedRenderer({ sender: webContents, senderFrame: frame })
    callback(trusted && permission === 'media')
  })

  // Демонстрация экрана: в Electron getDisplayMedia() без этого хендлера отклоняется
  // (браузерный пикер Chrome здесь недоступен — источник надо выдать самим).
  // Отдаём основной экран; выбор конкретного окна можно добавить позже своим UI.
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      // Экран отдаём только главному доверенному окну: если кадр идентифицируется
      // и не является главным нашим — отказ. Нет кадра в запросе (старый API) —
      // прежнее поведение.
      if (request.frame && !isTrustedRenderer({ sender: { mainFrame: request.frame.top ?? request.frame }, senderFrame: request.frame })) {
        return callback({})
      }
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

// IPC-обработчики безопасного шифрования ключей (safeStorage).
// Сама логика (fail-closed + версия блоба) живёт в safeStorage.cjs — там её покрывает тест.
// Проверяем кадр-отправитель, как у мостов SmartNet: без этого к хранилищу ключей
// дотянулся бы любой кадр внутри окна.
ipcMain.handle('safe-encrypt', async (event, plaintext) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  return safeEncrypt(safeStorage, plaintext)
})

ipcMain.handle('safe-decrypt', async (event, stored) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  return safeDecrypt(safeStorage, stored)
})

ipcMain.handle('safe-is-available', async (event) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  return safeStorage.isEncryptionAvailable()
})

// ===== Локальные необработанные шумы для следующего этапа SmartNet =====
// Только dev-сборка: в установленном приложении этот мост не должен существовать.
// Иначе любой код в рендерере мог писать WAV на диск E: и открывать проводник.
if (!app.isPackaged) {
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
}

// ===== Обновление приложения (проверка версии — на странице, установка — здесь) =====

// Версия приложения из package.json (в упакованном виде — версия установленной сборки).
// Рендереру самому её не узнать: страница «не знает», каким exe она открыта.
ipcMain.handle('app-get-version', (event) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  return app.getVersion()
})

ipcMain.handle('update-check', async (event) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  pendingElectronUpdate = null
  const installedVersion = app.getVersion()
  const release = await loadVerifiedDesktopRelease()
  if (!isNewerVersion(release.version, installedVersion)) return null
  pendingElectronUpdate = release
  return { installedVersion, ...release }
})

// Скачать установщик во временную папку и запустить. Качает главный процесс: у страницы
// (file://) нет ни прав писать на диск, ни возможности запустить exe. Прогресс шлём
// рендереру событиями update-download-progress — модалка рисует полосу загрузки.
ipcMain.handle('update-download-install', async (event) => {
  if (!isTrustedRenderer(event)) throw new Error('Forbidden')
  const release = pendingElectronUpdate
  if (!release) throw new Error('Сначала проверьте подписанный манифест обновления')
  const target = requireTrustedUpdateUrl(release.downloadUrl)
  const sha256 = requireSha256(release.sha256)
  pendingElectronUpdate = null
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
