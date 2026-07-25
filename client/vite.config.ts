// defineConfig берётся из vitest/config, а не из vite: так тесты используют ту же
// конфигурацию, что и сборка (в первую очередь плагин React — тестируемые модули
// импортируют .tsx-компоненты), и отдельный конфиг под тесты не нужен.
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Версия приложения в бандл подставляется из package.json — единственного источника
// правды для веба и Electron (у APK своя, из android-release.json/BuildConfig).
const APP_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

// base: './' — чтобы пути к ассетам работали и внутри Electron (file://) после сборки
export default defineConfig({
  base: './',
  plugins: [react()],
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
