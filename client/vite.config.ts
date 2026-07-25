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

// base: './' — чтобы пути к ассетам работали и внутри Electron (file://) после сборки
export default defineConfig({
  base: './',
  plugins: [react(), dfn3DevAssets()],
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
