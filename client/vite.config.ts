// defineConfig берётся из vitest/config, а не из vite: так тесты используют ту же
// конфигурацию, что и сборка (в первую очередь плагин React — тестируемые модули
// импортируют .tsx-компоненты), и отдельный конфиг под тесты не нужен.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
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

// Ассеты тестового шумодава GTCRN (модель + рантайм onnxruntime): та же схема, что и
// у dfn3 — вне git, в проде раздаёт сервер префиксом /gtcrn/.
// Качаются скриптом: npm --prefix client run gtcrn:assets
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

// onnxruntime-web ссылается на свой wasm через `new URL("...wasm", import.meta.url)`, и
// Vite по этому шаблону утаскивает файл в dist — 13,5 МБ, которые потом уезжают внутрь
// установщиков десктопа мёртвым грузом (уже проходили это с ассетами DeepFilterNet).
//
// Оба таких места в рантайме — запасные пути «если wasmPaths не задан»: одно под
// `locateFile ? ... : ...`, второе под `!wasmPaths && ...`. Мы задаём wasmPaths всегда
// (gtcrnWorker.ts), поэтому они недостижимы. Отвязываем их от import.meta.url: выражение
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
  plugins: [keepOrtWasmOutOfBundle(), react(), dfn3DevAssets(), gtcrnDevAssets()],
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
      ignored: ['**/src-tauri/**']
    }
  },
  test: {
    // По умолчанию 'node' — чистая логика из src/lib. Тесты, которые рендерят
    // компоненты, объявляют среду сами докблоком `@vitest-environment jsdom`:
    // так jsdom поднимается только там, где он нужен, и не замедляет остальные.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    // Android/Tauri/Electron сюда не попадают: там свои тулчейны и свои прогоны.
    exclude: ['node_modules/**', 'dist/**', 'android/**', 'src-tauri/**', 'release/**']
  }
})
