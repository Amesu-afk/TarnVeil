// defineConfig берётся из vitest/config, а не из vite: так тесты используют ту же
// конфигурацию, что и сборка (в первую очередь плагин React — тестируемые модули
// импортируют .tsx-компоненты), и отдельный конфиг под тесты не нужен.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// base: './' — чтобы пути к ассетам работали и внутри Electron (file://) после сборки
export default defineConfig({
  base: './',
  plugins: [react()],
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
    // environment: 'node' — покрываем чистую логику из src/lib. Как только появятся
    // тесты, рендерящие компоненты, им понадобится jsdom/happy-dom отдельной средой.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    // Android/Tauri/Electron сюда не попадают: там свои тулчейны и свои прогоны.
    exclude: ['node_modules/**', 'dist/**', 'android/**', 'src-tauri/**', 'release/**']
  }
})
