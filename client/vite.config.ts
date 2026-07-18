import { defineConfig } from 'vite'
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
  }
})
