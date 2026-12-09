// defineConfig берётся из vitest/config, а не из vite: так тесты используют ту же
// конфигурацию, что и сборка (в первую очередь плагин React — тестируемые модули
// импортируют .tsx-компоненты), и отдельный конфиг под тесты не нужен.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Версия приложения в бандл подставляется из package.json — единственного источника
// правды для веба и Electron (у APK своя, из android-release.json/BuildConfig).
const APP_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

// Ассеты нейросетевого шумодава (~24 МБ) намеренно НЕ лежат в public/: оттуда Vite
// скопировал бы их в dist, а electron-builder и Tauri — внутрь установщика, раздув его
// примерно на 14 МБ ради файлов, которыми десктоп всё равно не пользуется (он берёт их
// с прод-сервера по appOrigin()). В проде их раздаёт сервер префиксом /dfn3/ из папки
// вне git; dev-серверу подставляем тот же путь этим плагином.
// Качаются скриптом: npm --prefix client run dfn3:assets
function dfn3DevAssets(): Plugin {
  const root = fileURLToPath(new URL('./dfn3-assets', import.meta.url))
  return {
    name: 'dfn3-dev-assets',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/dfn3', (req, res, next) => {
        const rel = normalize((req.url ?? '/').split('?')[0])
        const file = join(root, rel)
        // Не выпускаем за пределы папки: путь приходит из запроса.
        if (!file.startsWith(root + sep)) return next()
        if (!existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    }
  }
}

// Рантайм onnxruntime для нейрошумодава: та же схема, что и у dfn3 — вне git, в проде
// раздаёт сервер префиксом /gtcrn/. Имя префикса историческое: каскад GTCRN удалён.
// Качается скриптом: npm --prefix client run gtcrn:assets
function gtcrnDevAssets(): Plugin {
  const root = fileURLToPath(new URL('./gtcrn-assets', import.meta.url))
  return {
    name: 'gtcrn-dev-assets',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/gtcrn', (req, res, next) => {
        const rel = normalize((req.url ?? '/').split('?')[0])
        const file = join(root, rel)
        if (!file.startsWith(root + sep)) return next()
        if (!existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm')
          ? 'application/wasm'
          : file.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    }
  }
}

// Локальная копия нашей обучаемой SmartNet лежит вне git рядом с остальными
// тяжёлыми аудио-ассетами. В dev она доступна по /smartnet/, чтобы браузерная и
// desktop-сборка могли сравнивать её с текущим «Умным» без публикации модели.
function smartnetDevAssets(): Plugin {
  const root = fileURLToPath(new URL('./smartnet-assets', import.meta.url))
  return {
    name: 'smartnet-dev-assets',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/smartnet', (req, res, next) => {
        const rel = normalize((req.url ?? '/').split('?')[0])
        const file = join(root, rel)
        if (!file.startsWith(root + sep)) return next()
        if (!existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        createReadStream(file).pipe(res)
      })
    }
  }
}

// В обычном браузере нет безопасного API для записи прямо на E:. На локалке даём
// странице узкий dev-only endpoint: только четыре категории, только WAV до 32 МБ и
// только фиксированная папка рядом с обучением SmartNet. В production этого плагина нет.
function localNoiseDataset(): Plugin {
  const root = 'E:\\TarnVeil_GTCRN_Training\\smartnet\\real-noise'
  const categories = new Set(['mouse', 'keyboard', 'breath', 'room'])

  const json = (res: import('node:http').ServerResponse, status: number, value: unknown) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(value))
  }

  const ensureRoot = async () => {
    if (!existsSync('E:\\')) throw new Error('Диск E: недоступен — подключите его и попробуйте снова')
    await mkdir(root, { recursive: true })
  }

  const status = async () => {
    await ensureRoot()
    const counts: Record<string, number> = { mouse: 0, keyboard: 0, breath: 0, room: 0 }
    await Promise.all([...categories].map(async (category) => {
      const entries = await readdir(join(root, category), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      counts[category] = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.wav')).length
    }))
    return { root, counts }
  }

  const readBody = async (req: import('node:http').IncomingMessage) => {
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    for await (const value of req) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
      size += chunk.length
      if (size > 32 * 1024 * 1024) tooLarge = true
      if (!tooLarge) chunks.push(chunk)
    }
    if (tooLarge) throw new Error('WAV-запись больше 32 МБ')
    return Buffer.concat(chunks)
  }

  return {
    name: 'local-noise-dataset',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__tarnveil-noise-dataset', async (req, res) => {
        const origin = req.headers.origin
        if (origin && origin !== 'http://127.0.0.1:5173' && origin !== 'http://localhost:5173') {
          json(res, 403, { error: 'Локальный рекордер доступен только с локальной TarnVeil' })
          return
        }

        try {
          const target = new URL(req.url ?? '/', 'http://local')
          if (req.method === 'GET' && target.pathname === '/status') {
            json(res, 200, await status())
            return
          }
          if (req.method === 'POST' && target.pathname === '/open') {
            await ensureRoot()
            execFile('explorer.exe', [root])
            json(res, 200, { root })
            return
          }
          if (req.method !== 'POST' || target.pathname !== '/save') {
            json(res, 404, { error: 'Неизвестная команда локального рекордера' })
            return
          }

          const category = target.searchParams.get('category') ?? ''
          if (!categories.has(category)) throw new Error('Неизвестная категория обучающего шума')
          const rawMetadata = Array.isArray(req.headers['x-tarnveil-noise-metadata'])
            ? req.headers['x-tarnveil-noise-metadata'][0]
            : req.headers['x-tarnveil-noise-metadata']
          const metadata = JSON.parse(decodeURIComponent(rawMetadata ?? '')) as Record<string, unknown>
          const durationMs = Math.round(Number(metadata.durationMs))
          if (!Number.isFinite(durationMs) || durationMs < 2000 || durationMs > 60_000) {
            throw new Error('Допустимая длина записи — от 2 до 60 секунд')
          }

          const wav = await readBody(req)
          if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
            throw new Error('Запись не является WAV-файлом')
          }
          await ensureRoot()
          const categoryDir = join(root, category)
          await mkdir(categoryDir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          const baseName = `${category}-${stamp}-${randomBytes(4).toString('hex')}`
          const filePath = join(categoryDir, `${baseName}.wav`)
          const metadataPath = join(categoryDir, `${baseName}.json`)
          await writeFile(filePath, wav, { flag: 'wx' })
          try {
            await writeFile(metadataPath, JSON.stringify({
              category,
              capturedAt: new Date().toISOString(),
              rawCaptureRequested: true,
              ...metadata,
              durationMs,
            }, null, 2), { encoding: 'utf8', flag: 'wx' })
          } catch (error) {
            await rm(filePath, { force: true }).catch(() => {})
            throw error
          }
          json(res, 200, { ...await status(), filePath })
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : 'Не удалось сохранить запись' })
        }
      })
    }
  }
}

// onnxruntime-web ссылается на свой wasm через `new URL("...wasm", import.meta.url)`, и
// Vite по этому шаблону утаскивает файл в dist — 13,5 МБ, которые потом уезжают внутрь
// установщиков десктопа мёртвым грузом (уже проходили это с ассетами DeepFilterNet).
//
// Оба таких места в рантайме — запасные пути «если wasmPaths не задан»: одно под
// `locateFile ? ... : ...`, второе под `!wasmPaths && ...`. Мы задаём wasmPaths всегда
// (smartnetWorker.ts и smartnetVadWorker.ts), поэтому они недостижимы. Отвязываем их от import.meta.url: выражение
// остаётся честным URL, но перестаёт совпадать с шаблоном ассетов Vite, и файл берётся
// оттуда, откуда и задумано, — со своего сервера по /gtcrn/ort/.
function keepOrtWasmOutOfBundle(): Plugin {
  return {
    name: 'ort-wasm-out-of-bundle',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('onnxruntime-web') || !code.includes('ort-wasm')) return null
      const patched = code.replace(
        /new URL\((["'][^"']*ort-wasm[^"']*["'])\s*,\s*import\.meta\.url\)/g,
        'new URL($1, self.location.href)',
      )
      return patched === code ? null : { code: patched, map: null }
    }
  }
}

// base: './' — чтобы пути к ассетам работали и внутри Electron (file://) после сборки
export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        audioCheck: fileURLToPath(new URL('./check-audio.html', import.meta.url)),
      },
    },
  },
  plugins: [
    keepOrtWasmOutOfBundle(),
    react(),
    dfn3DevAssets(),
    gtcrnDevAssets(),
    smartnetDevAssets(),
    localNoiseDataset(),
  ],
  // Worker собирается ОТДЕЛЬНЫМ проходом Rollup, и плагины основного списка в него не
  // попадают. Именно там живёт импорт onnxruntime, поэтому плагин нужно отдать и сюда —
  // иначе 13,5 МБ wasm снова окажутся в dist.
  worker: {
    format: 'es',
    plugins: () => [keepOrtWasmOutOfBundle()]
  },
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: {
      // Rust rebuilds independently; Vite should not watch Cargo output/source files.
      // Атомарная замена файлов идёт через временную папку .<файл>.<pid>.tmpdir: вотчер
      // успевал схватить исчезающий файл и ронял dev-сервер с EBUSY. Такие папки не смотрим.
      // Тяжёлые бинарники (ONNX-модели, wasm) раздаются отдельными middleware и в HMR не
      // участвуют: файл держал другой процесс, fs.watch падал с EBUSY и убивал dev-сервер.
      ignored: [
        '**/src-tauri/**',
        '**/.*.tmpdir/**',
        '**/smartnet-native-assets/**',
        '**/smartnet-assets/**',
        '**/dfn3-assets/**',
        '**/gtcrn-assets/**',
        '**/gtcrn-testdata/**',
        '**/release/**',
        '**/release-*/**',
        '**/dist/**',
        '**/android/**'
      ]
    }
  },
  test: {
    // По умолчанию 'node' — чистая логика из src/lib. Тесты, которые рендерят
    // компоненты, объявляют среду сами докблоком `@vitest-environment jsdom`:
    // так jsdom поднимается только там, где он нужен, и не замедляет остальные.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    // Среда объявляется русскоязычной: язык интерфейса теперь выбирается по языкам
    // браузера, а jsdom по умолчанию английский — без этого тесты с русскими
    // подписями зависели бы от локали тестового окружения.
    setupFiles: ['./src/test/setupLanguage.ts'],
    // Android/Tauri/Electron сюда не попадают: там свои тулчейны и свои прогоны.
    exclude: ['node_modules/**', 'dist/**', 'android/**', 'src-tauri/**', 'release/**'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', 'src/test/**'],
      reporter: ['text-summary', 'json-summary'],
      // Пороги — от замеренной базы (lines 58.6 / statements 56.0 / branches 50.5 /
      // functions 44.8) с запасом около трёх пунктов: гейт ловит регрессию, а не шум.
      thresholds: { lines: 55, statements: 53, branches: 47, functions: 42 }
    }
  }
})
